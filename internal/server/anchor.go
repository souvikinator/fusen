package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"unicode/utf8"

	"github.com/souvikinator/fusen/internal/store"
	"github.com/souvikinator/fusen/web"
)

type anchorShape struct {
	Quote    string   `json:"quote,omitempty"`
	Prefix   string   `json:"prefix,omitempty"`
	Suffix   string   `json:"suffix,omitempty"`
	Selector string   `json:"selector,omitempty"`
	Text     string   `json:"text,omitempty"`
	Frame    string   `json:"frame,omitempty"`
	Opens    []string `json:"opens,omitempty"`
	X        *float64 `json:"x,omitempty"`
	Y        *float64 `json:"y,omitempty"`
}

func emptyAnchor(raw json.RawMessage) bool {
	trimmed := bytes.TrimSpace(raw)
	return len(trimmed) == 0 || string(trimmed) == "null"
}

func guestAnchor(raw json.RawMessage) (store.Anchor, error) {
	if emptyAnchor(raw) {
		return nil, nil
	}
	anchor, err := decodeAnchor(raw)
	if err != nil {
		return nil, err
	}
	limits := web.Limits().Anchor
	for _, field := range []struct {
		text  string
		limit int
	}{
		{anchor.Quote, limits.Quote},
		{anchor.Prefix, limits.Prefix},
		{anchor.Suffix, limits.Suffix},
		{anchor.Selector, limits.Selector},
		{anchor.Text, limits.Text},
		{anchor.Frame, limits.Frame},
	} {
		if utf8.RuneCountInString(field.text) > field.limit {
			return nil, errorf(http.StatusBadRequest, "anchor is too long")
		}
	}
	if !fitsOpens(anchor.Opens, web.Limits().AnchorOpens) {
		return nil, errorf(http.StatusBadRequest, "anchor is too long")
	}
	if !isFraction(anchor.X) || !isFraction(anchor.Y) {
		return nil, errorf(http.StatusBadRequest, "anchor x and y must be between 0 and 1")
	}
	clean, err := json.Marshal(anchor)
	if err != nil {
		return nil, errorf(http.StatusBadRequest, "anchor can't be stored")
	}
	if string(clean) == "{}" {
		return nil, nil
	}
	return clean, nil
}

func decodeAnchor(raw json.RawMessage) (anchorShape, error) {
	var fields map[string]json.RawMessage
	err := json.Unmarshal(raw, &fields)
	if err != nil {
		return anchorShape{}, errorf(http.StatusBadRequest, "anchor must be an object of text fields")
	}
	var anchor anchorShape
	// Exact names, as the Worker reads them: unmarshalling into the struct would also take "Quote".
	targets := map[string]any{
		"quote": &anchor.Quote, "prefix": &anchor.Prefix, "suffix": &anchor.Suffix,
		"selector": &anchor.Selector, "text": &anchor.Text, "frame": &anchor.Frame, "opens": &anchor.Opens,
		"x": &anchor.X, "y": &anchor.Y,
	}
	for name, target := range targets {
		value, ok := fields[name]
		if !ok {
			continue
		}
		err = json.Unmarshal(value, target)
		if err != nil {
			return anchorShape{}, errorf(http.StatusBadRequest, "anchor must be an object of text fields")
		}
	}
	return anchor, nil
}

func fitsOpens(opens []string, limits web.OpensLimits) bool {
	if len(opens) > limits.Count {
		return false
	}
	for _, selector := range opens {
		if selector == "" || utf8.RuneCountInString(selector) > limits.Runes {
			return false
		}
	}
	return true
}

func isFraction(value *float64) bool {
	return value == nil || (*value >= 0 && *value <= 1)
}
