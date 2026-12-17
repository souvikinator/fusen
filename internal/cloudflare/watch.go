package cloudflare

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"golang.org/x/net/websocket"
)

const (
	pingEvery    = time.Minute
	silentFor    = 2*pingEvery + callTimeout
	hangUpWithin = time.Second
)

// Watch holds a WebSocket to the Worker and calls nudge on connect and on news.
func (c *Client) Watch(ctx context.Context, nudge func()) error {
	conn, err := c.dial(ctx)
	if err != nil {
		if ctx.Err() != nil {
			return nil
		}
		return err
	}
	stop := context.AfterFunc(ctx, func() { hangUp(conn) })
	pingCtx, stopPinging := context.WithCancel(ctx)
	pinged := make(chan struct{})
	go func() {
		defer close(pinged)
		ping(pingCtx, conn)
	}()
	defer func() {
		stopPinging()
		if stop() {
			hangUp(conn)
		}
		<-pinged
	}()

	nudge()
	err = listen(conn, nudge)
	if ctx.Err() != nil {
		return nil
	}
	return fmt.Errorf("%w at %s: live connection lost: %w", ErrWorker, c.conn.Host(), err)
}

func (c *Client) dial(ctx context.Context) (*websocket.Conn, error) {
	config, err := websocket.NewConfig(SocketURL(c.conn.URL)+"/_owner/socket", c.conn.URL)
	if err != nil {
		return nil, fmt.Errorf("%w at %s: %w", ErrWorker, c.conn.Host(), err)
	}
	config.Header = http.Header{"Authorization": {"Bearer " + c.conn.Secret}}
	dialCtx, cancel := context.WithTimeout(ctx, callTimeout)
	defer cancel()
	conn, err := config.DialContext(dialCtx)
	if err != nil {
		return nil, fmt.Errorf("%w at %s: live connection: %w", ErrWorker, c.conn.Host(), err)
	}
	return conn, nil
}

func listen(conn *websocket.Conn, nudge func()) error {
	for {
		err := conn.SetReadDeadline(time.Now().Add(silentFor))
		if err != nil {
			return fmt.Errorf("read: %w", err)
		}
		var message string
		err = websocket.Message.Receive(conn, &message)
		if err != nil {
			return fmt.Errorf("read: %w", err)
		}
		var news struct {
			Event string `json:"event"`
		}
		err = json.Unmarshal([]byte(message), &news)
		if err == nil && (news.Event == "inbox" || news.Event == "people") {
			nudge()
		}
	}
}

func hangUp(conn *websocket.Conn) {
	_ = conn.SetWriteDeadline(time.Now().Add(hangUpWithin))
	_ = conn.Close()
}

func ping(ctx context.Context, conn *websocket.Conn) {
	ticker := time.NewTicker(pingEvery)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			err := conn.SetWriteDeadline(time.Now().Add(callTimeout))
			if err != nil {
				return
			}
			err = websocket.Message.Send(conn, "ping")
			if err != nil {
				return
			}
		}
	}
}

// SocketURL is the Worker's WebSocket address.
func SocketURL(workerURL string) string {
	rest, ok := strings.CutPrefix(workerURL, "https://")
	if ok {
		return "wss://" + rest
	}
	return "ws://" + strings.TrimPrefix(workerURL, "http://")
}
