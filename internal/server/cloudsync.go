package server

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"sync"
	"time"

	"github.com/souvikinator/fusen/internal/cloudflare"
	"github.com/souvikinator/fusen/internal/config"
	"github.com/souvikinator/fusen/internal/people"
	"github.com/souvikinator/fusen/internal/store"
	"github.com/souvikinator/fusen/web"
)

const (
	retryAfter = time.Second
	retryMax   = 5 * time.Minute
	lookAgain  = 5 * time.Minute
	syncSettle = time.Second
)

var errLackingFiles = errors.New("the Worker lacks files of some pages, so it did not take their lists")

type cloudSync struct {
	s       *Server
	failing bool
	changes chan struct{}
	// lists holds a page while its lists are read and sent, with what they name: by a sync or by a publish.
	lists pageLocks

	mu         sync.Mutex
	instance   int64
	pushed     map[string][sha256.Size]byte
	toldPeople map[string][]people.Person
	toldAgents map[string]cloudflare.Agent
	ack        int64
	told       told

	goneMu sync.Mutex
	gone   map[string]bool
	lost   cloudflare.Connection

	awayMu sync.Mutex
	away   map[string][]people.Person
}

type told struct {
	ack    int64
	limits config.Limits
}

func newCloudSync(s *Server) *cloudSync {
	return &cloudSync{
		s: s, changes: make(chan struct{}, 1), pushed: map[string][sha256.Size]byte{},
		toldPeople: map[string][]people.Person{}, toldAgents: map[string]cloudflare.Agent{}, gone: map[string]bool{},
	}
}

func (c *cloudSync) changed() { poke(c.changes) }

func poke(news chan<- struct{}) {
	select {
	case news <- struct{}{}:
	default:
	}
}

func (c *cloudSync) awayOn(pageID string) []people.Person {
	c.awayMu.Lock()
	defer c.awayMu.Unlock()
	return c.away[pageID]
}

func (c *cloudSync) setAway(away map[string][]people.Person) {
	c.awayMu.Lock()
	before := c.away
	c.away = away
	c.awayMu.Unlock()
	for pageID := range before {
		_, isStill := away[pageID]
		if !isStill {
			c.s.tellPeople(pageID, nil)
		}
	}
	for pageID, list := range away {
		if !slices.Equal(list, before[pageID]) {
			c.s.tellPeople(pageID, nil)
		}
	}
}

func (c *cloudSync) run(ctx context.Context) {
	wait := retryAfter
	for ctx.Err() == nil {
		changed := c.s.store.Changed()
		client, err := c.s.worker()
		if err != nil && !errors.Is(err, cloudflare.ErrNotConnected) {
			c.report(err)
		}
		if err != nil || !c.hasPages(client) || c.isLost(client) {
			pause(ctx, lookAgain, changed)
			continue
		}
		started := time.Now()
		err = c.s.renewShells(ctx, client)
		if err != nil {
			c.s.log.Warn("renew pages on the Worker", "err", err)
		}
		err = c.connected(ctx, client)
		if err == nil {
			wait = retryAfter
			continue
		}
		if c.checkLost(ctx, client) {
			continue
		}
		c.report(err)
		if time.Since(started) > retryMax {
			wait = retryAfter
		}
		pause(ctx, wait, nil)
		wait = min(2*wait, retryMax)
	}
}

func (c *cloudSync) connected(ctx context.Context, client *cloudflare.Client) error {
	c.mu.Lock()
	c.toldPeople, c.toldAgents = map[string][]people.Person{}, map[string]cloudflare.Agent{}
	c.mu.Unlock()
	defer c.setAway(nil)
	nudges, lost, hangUp := watchWorker(ctx, client)
	defer hangUp()

	look := time.NewTicker(lookAgain)
	defer look.Stop()
	changed := c.s.store.Changed()
	for {
		isAsked := false
		select {
		case <-ctx.Done():
			return nil
		case err := <-lost:
			return err
		case <-look.C:
			if !c.isCurrent(client) {
				return nil
			}
			continue
		case <-nudges:
			isAsked = true
		case <-c.changes:
		case <-changed:
			pause(ctx, syncSettle, nil)
		}
		if !c.isCurrent(client) {
			return nil
		}
		// Taken before the sync reads the comments, so one written while it runs starts the next.
		changed = c.s.store.Changed()
		err := c.sync(ctx, isAsked)
		if err != nil {
			return err
		}
		c.report(nil)
	}
}

func watchWorker(ctx context.Context, client *cloudflare.Client) (nudges <-chan struct{}, lost <-chan error, hangUp func()) {
	ctx, cancel := context.WithCancel(ctx)
	news := make(chan struct{}, 1)
	ended := make(chan error, 1)
	var listening sync.WaitGroup
	listening.Go(func() { ended <- client.Watch(ctx, func() { poke(news) }) })
	return news, ended, func() {
		cancel()
		listening.Wait()
	}
}

func (c *cloudSync) checkLost(ctx context.Context, client *cloudflare.Client) bool {
	_, err := client.Info(ctx)
	if !errors.Is(err, cloudflare.ErrLost) {
		return false
	}
	c.goneMu.Lock()
	defer c.goneMu.Unlock()
	c.lost = client.Connection()
	c.s.log.Warn("cloudflare", "err", err)
	return true
}

func (c *cloudSync) isLost(client *cloudflare.Client) bool {
	c.goneMu.Lock()
	defer c.goneMu.Unlock()
	return c.lost == client.Connection()
}

func (c *cloudSync) found(client *cloudflare.Client) {
	c.goneMu.Lock()
	defer c.goneMu.Unlock()
	if c.lost == client.Connection() {
		c.lost = cloudflare.Connection{}
	}
}

func (c *cloudSync) stillLost(ctx context.Context, client *cloudflare.Client) bool {
	if !c.isLost(client) {
		return false
	}
	_, err := client.Info(ctx)
	if err != nil {
		return true
	}
	c.found(client)
	return false
}

func (c *cloudSync) hasPages(client *cloudflare.Client) bool {
	conn := client.Connection()
	return len(c.s.pagesToSync(time.Now(), &conn)) > 0
}

func (c *cloudSync) isCurrent(client *cloudflare.Client) bool {
	now, err := c.s.worker()
	return err == nil && now.Connection() == client.Connection() && c.hasPages(now)
}

func pause(ctx context.Context, d time.Duration, wake <-chan struct{}) {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
	case <-wake:
	case <-timer.C:
	}
}

func (c *cloudSync) isGone(pageID string) bool {
	c.goneMu.Lock()
	defer c.goneMu.Unlock()
	return c.gone[pageID]
}

func (s *Server) pagesToSync(now time.Time, conn *cloudflare.Connection) []string {
	var pages []string
	waiting := time.Duration(web.Limits().WaitingDays) * 24 * time.Hour
	for _, record := range s.store.CloudflarePages() {
		if onWorker(&record, conn) && (record.ExpiresAt == nil || now.Before(record.ExpiresAt.Add(waiting))) {
			pages = append(pages, record.PageID)
		}
	}
	return pages
}

func (c *cloudSync) uploaded(pageID string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	delete(c.pushed, pageID)
	delete(c.toldPeople, pageID)
	delete(c.toldAgents, pageID)
	c.goneMu.Lock()
	defer c.goneMu.Unlock()
	delete(c.gone, pageID)
}

func (c *cloudSync) sync(ctx context.Context, isAsked bool) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	client, err := c.s.worker()
	if errors.Is(err, cloudflare.ErrNotConnected) {
		return nil
	}
	if err != nil {
		return err
	}
	conn := client.Connection()
	pages := c.s.pagesToSync(time.Now(), &conn)
	if len(pages) == 0 {
		return nil
	}
	return c.trade(ctx, client, pages, isAsked)
}

func (c *cloudSync) report(err error) {
	switch {
	case err == nil && c.failing:
		c.s.log.Info("cloudflare sync works again")
		c.failing = false
	case err != nil && !c.failing:
		c.s.log.Warn("cloudflare sync", "err", err)
		c.failing = true
	case err != nil:
		c.s.log.Debug("cloudflare sync", "err", err)
	}
}

func (c *cloudSync) trade(ctx context.Context, client *cloudflare.Client, pages []string, isAsked bool) error {
	limits, err := c.s.pageLimits()
	if err != nil {
		return err
	}
	req, sums, answer, err := c.exchange(ctx, client, pages, limits, isAsked)
	if err != nil || req == nil {
		return err
	}
	c.told = told{ack: req.Ack, limits: limits}
	if answer.Instance != c.instance {
		c.instance, c.pushed = answer.Instance, map[string][sha256.Size]byte{}
	}
	for _, pageID := range answer.Missing {
		delete(sums, pageID)
	}
	maps.Copy(c.pushed, sums)
	maps.Copy(c.toldPeople, req.People)
	maps.Copy(c.toldAgents, req.Agents)
	c.setAway(answer.People)
	c.noteGone(pages, answer.Pages)
	err = c.s.takeGuestComments(ctx, client, answer.Entries)
	if err != nil {
		return err
	}
	c.ack = answer.Rev
	if len(answer.Missing) > 0 {
		return fmt.Errorf("%w: %v", errLackingFiles, answer.Missing)
	}
	return nil
}

// exchange sends this side's news, with what its lists name first, and returns the Worker's. No publish sends one of
// the pages meanwhile. req is nil when there was nothing to say.
func (c *cloudSync) exchange(ctx context.Context, client *cloudflare.Client, pages []string, limits config.Limits, isAsked bool) (
	req *cloudflare.SyncRequest, sums map[string][sha256.Size]byte, answer cloudflare.SyncResponse, err error,
) {
	unlock := c.lists.lockAll(pages)
	defer unlock()
	req, sums, err = c.news(pages, limits)
	if err != nil {
		return nil, nil, answer, err
	}
	now := told{ack: req.Ack, limits: limits}
	if !isAsked && len(req.Threads) == 0 && len(req.People) == 0 && len(req.Agents) == 0 && now == c.told {
		return nil, nil, answer, nil
	}
	for pageID, threads := range req.Threads {
		err = c.s.sendBlobs(ctx, client, pageID, &cloudLists{Threads: threads, Places: req.Places[pageID]})
		if err != nil {
			return nil, nil, answer, err
		}
	}
	answer, err = client.Sync(ctx, req)
	return req, sums, answer, err
}

// news is what the Worker hasn't heard yet. Lists too long to go together wait for the next sync, which is asked for.
func (c *cloudSync) news(pages []string, limits config.Limits) (*cloudflare.SyncRequest, map[string][sha256.Size]byte, error) {
	req := &cloudflare.SyncRequest{
		Instance: c.instance, Ack: c.ack, Threads: map[string][]store.Thread{}, Places: map[string]map[string]store.Place{},
		People: map[string][]people.Person{}, Agents: map[string]cloudflare.Agent{}, Limits: limits,
	}
	sums := map[string][sha256.Size]byte{}
	size := 0
	now := time.Now()
	for _, pageID := range pages {
		// The Worker takes nothing for an ended page. It is synced only for the comments left before.
		record, ok := c.s.store.CloudflareOf(pageID)
		if ok && isExpired(record.ExpiresAt, now) {
			continue
		}
		c.addWhoIsHere(req, pageID)
		lists := c.s.workerLists(pageID, c.s.store.CopyPlaces(pageID))
		raw, err := json.Marshal(lists)
		if err != nil {
			return nil, nil, fmt.Errorf("cloudflare sync: %w", err)
		}
		sum := sha256.Sum256(raw)
		if sum == c.pushed[pageID] {
			continue
		}
		size += len(raw)
		if size > web.Limits().PageKilobytes*1024 && len(sums) > 0 {
			c.changed()
			continue
		}
		req.Threads[pageID], req.Places[pageID], sums[pageID] = lists.Threads, lists.Places, sum
	}
	return req, sums, nil
}

// addWhoIsHere adds the page's people and agent, where they are not as the Worker was told.
func (c *cloudSync) addWhoIsHere(req *cloudflare.SyncRequest, pageID string) {
	here := c.s.peopleHere(pageID)
	if !slices.Equal(here, c.toldPeople[pageID]) {
		req.People[pageID] = here
	}
	agent := c.s.workerAgent(pageID)
	told, isTold := c.toldAgents[pageID]
	if !isTold || agent != told {
		req.Agents[pageID] = agent
	}
}

// noteGone marks the pages the Worker no longer has, and tells the owner's tabs of those whose mark changed, since
// their Cloudflare link stopped or started working.
func (c *cloudSync) noteGone(pages, there []string) {
	if there == nil {
		return
	}
	for _, pageID := range c.markGone(pages, there) {
		c.s.tellSharing(pageID)
	}
}

func (c *cloudSync) markGone(pages, there []string) []string {
	now := time.Now()
	c.goneMu.Lock()
	defer c.goneMu.Unlock()
	var changed []string
	for _, pageID := range pages {
		record, ok := c.s.store.CloudflareOf(pageID)
		isGone := ok && !isExpired(record.ExpiresAt, now) && !slices.Contains(there, pageID)
		if isGone != c.gone[pageID] {
			changed = append(changed, pageID)
		}
		c.gone[pageID] = isGone
	}
	return changed
}
