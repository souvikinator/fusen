package server

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"unicode/utf8"

	"github.com/souvikinator/fusen/internal/store"
	"github.com/souvikinator/fusen/web"
)

type anchorTexts struct {
	Quote    string `json:"quote,omitempty"`
	Prefix   string `json:"prefix,omitempty"`
	Suffix   string `json:"suffix,omitempty"`
	Selector string `json:"selector,omitempty"`
	Text     string `json:"text,omitempty"`
	Frame    string `json:"frame,omitempty"`
	Tag      string `json:"tag,omitempty"`
}

type anchorMeasure struct {
	Of string  `json:"of"`
	At float64 `json:"at"`
	By float64 `json:"by"`
}

type anchorNear struct {
	Piece  anchorTexts   `json:"piece"`
	Across anchorMeasure `json:"across"`
	Down   anchorMeasure `json:"down"`
}

type anchorShape struct {
	anchorTexts

	Opens  []string        `json:"opens,omitempty"`
	X      *float64        `json:"x,omitempty"`
	Y      *float64        `json:"y,omitempty"`
	Near   *anchorNear     `json:"near,omitempty"`
	Memory json.RawMessage `json:"memory,omitempty"`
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
	clean, err := json.Marshal(anchor)
	if err != nil {
		return nil, errorf(http.StatusBadRequest, "anchor can't be stored")
	}
	if string(clean) == "{}" {
		return nil, nil
	}
	return clean, nil
}

func decodeFields(raw json.RawMessage, targets map[string]any) error {
	var fields map[string]json.RawMessage
	err := json.Unmarshal(raw, &fields)
	if err != nil {
		return fmt.Errorf("read the fields: %w", err)
	}
	for name, target := range targets {
		value, ok := fields[name]
		if !ok {
			continue
		}
		err = json.Unmarshal(value, target)
		if err != nil {
			return fmt.Errorf("read %s: %w", name, err)
		}
	}
	return nil
}

func (texts *anchorTexts) targets() map[string]any {
	return map[string]any{
		"quote": &texts.Quote, "prefix": &texts.Prefix, "suffix": &texts.Suffix,
		"selector": &texts.Selector, "text": &texts.Text, "frame": &texts.Frame, "tag": &texts.Tag,
	}
}

func (texts *anchorTexts) fit() bool {
	limits := web.Limits().Anchor
	for _, field := range []struct {
		text  string
		limit int
	}{
		{texts.Quote, limits.Quote},
		{texts.Prefix, limits.Prefix},
		{texts.Suffix, limits.Suffix},
		{texts.Selector, limits.Selector},
		{texts.Text, limits.Text},
		{texts.Frame, limits.Frame},
		{texts.Tag, limits.Tag},
	} {
		if utf8.RuneCountInString(field.text) > field.limit {
			return false
		}
	}
	return true
}

func decodeAnchor(raw json.RawMessage) (anchorShape, error) {
	var anchor anchorShape
	var near json.RawMessage
	targets := anchor.targets()
	targets["opens"] = &anchor.Opens
	targets["x"] = &anchor.X
	targets["y"] = &anchor.Y
	targets["near"] = &near
	targets["memory"] = &anchor.Memory
	err := decodeFields(raw, targets)
	if err != nil {
		return anchorShape{}, errorf(http.StatusBadRequest, "anchor must be an object of text fields")
	}
	if !anchor.fit() || !fitsOpens(anchor.Opens, web.Limits().AnchorOpens) {
		return anchorShape{}, errorf(http.StatusBadRequest, "anchor is too long")
	}
	if !isFraction(anchor.X) || !isFraction(anchor.Y) {
		return anchorShape{}, errorf(http.StatusBadRequest, "anchor x and y must be between 0 and 1")
	}
	if emptyAnchor(near) {
		return anchor, nil
	}
	anchor.Near, err = decodeNear(near)
	if err != nil {
		return anchorShape{}, err
	}
	return anchor, nil
}

func decodeNear(raw json.RawMessage) (*anchorNear, error) {
	var piece anchorTexts
	var rawPiece, rawAcross, rawDown json.RawMessage
	err := decodeFields(raw, map[string]any{"piece": &rawPiece, "across": &rawAcross, "down": &rawDown})
	if err == nil {
		err = decodeFields(rawPiece, piece.targets())
	}
	if err != nil {
		return nil, errorf(http.StatusBadRequest, "anchor must be an object of text fields")
	}
	if !piece.fit() {
		return nil, errorf(http.StatusBadRequest, "anchor is too long")
	}
	across, hasAcross := decodeMeasure(rawAcross)
	down, hasDown := decodeMeasure(rawDown)
	if piece == (anchorTexts{}) || !hasAcross || !hasDown {
		return nil, errorf(http.StatusBadRequest, "anchor near must name a piece and say how far the spot is from it")
	}
	return &anchorNear{Piece: piece, Across: across, Down: down}, nil
}

func decodeMeasure(raw json.RawMessage) (anchorMeasure, bool) {
	var from string
	var at, by *float64
	err := decodeFields(raw, map[string]any{"of": &from, "at": &at, "by": &by})
	isKnown := err == nil && at != nil && by != nil && isFraction(at) && slices.Contains(web.Limits().AnchorMeasuredFrom, from)
	if !isKnown {
		return anchorMeasure{}, false
	}
	return anchorMeasure{Of: from, At: *at, By: *by}, true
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
