package store

import "slices"

// Must match deletionOf in web/overlay/state.js (shared cases: test/rules/deletions.json).
type deletion struct {
	remove      []string
	withdraw    string
	wholeThread bool
}

func (t *Thread) find(id string) *Comment {
	for _, message := range t.Messages() {
		if message.ID == id {
			return &message
		}
	}
	return nil
}

func (t *Thread) answersTo(id string) []string {
	var answers []string
	for i := range t.Replies {
		if t.Replies[i].AskID == id {
			answers = append(answers, t.Replies[i].ID)
		}
	}
	return answers
}

func (t *Thread) everything() deletion {
	remove := make([]string, 0, 1+len(t.Replies))
	remove = append(remove, t.ID)
	for i := range t.Replies {
		remove = append(remove, t.Replies[i].ID)
	}
	return deletion{remove: remove, wholeThread: true}
}

func (t *Thread) without(remove []string) deletion {
	left := 0
	for _, message := range t.Messages() {
		if !slices.Contains(remove, message.ID) {
			left++
		}
	}
	if slices.Contains(remove, t.ID) || (left == 1 && t.Withdrawn) {
		return t.everything()
	}
	return deletion{remove: remove}
}

func (t *Thread) planDeletion(id, guestID string, isOwner bool) (deletion, error) {
	if isOwner {
		return t.ownerDeletion(id), nil
	}
	return t.guestDeletion(id, guestID)
}

func (t *Thread) ownerDeletion(id string) deletion {
	question := id
	asked := t.find(t.find(id).AskID)
	if asked != nil {
		question = asked.ID
	}
	return t.without(append([]string{question}, t.answersTo(question)...))
}

func (t *Thread) guestDeletion(id, guestID string) (deletion, error) {
	comment := t.find(id)
	if guestID == "" || comment.GuestID != guestID {
		return deletion{}, ErrNotYours
	}
	isFirst := id == t.ID
	switch {
	case comment.Withdrawn && isFirst && len(t.Replies) == 0:
		return t.everything(), nil
	case comment.Withdrawn:
		return deletion{}, ErrWithdrawn
	case isFirst && len(t.Replies) > 0, len(t.answersTo(id)) > 0:
		return deletion{withdraw: id}, nil
	default:
		return t.without([]string{id}), nil
	}
}
