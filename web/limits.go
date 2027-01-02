package web

import (
	"bytes"
	"encoding/json"
	"fmt"
	"sync"
)

// AnchorLimits is how many runes each text field of a comment's anchor may hold.
type AnchorLimits struct {
	Quote    int `json:"quote"`
	Prefix   int `json:"prefix"`
	Suffix   int `json:"suffix"`
	Selector int `json:"selector"`
	Text     int `json:"text"`
	Frame    int `json:"frame"`
	Tag      int `json:"tag"`
	Said     int `json:"said"`
}

// OpensLimits bound the controls an anchor remembers clicking to show its part of the page.
type OpensLimits struct {
	Count int `json:"count"`
	Runes int `json:"runes"`
}

// PageLimits are the default limits for one shared page and for each guest on it.
type PageLimits struct {
	CommentsPerMinute int `json:"commentsPerMinute"`
	CommentsPerPage   int `json:"commentsPerPage"`
	TabsPerPage       int `json:"tabsPerPage"`

	CommentsPerGuestPerMinute int `json:"commentsPerGuestPerMinute"`
	CommentsPerGuest          int `json:"commentsPerGuest"`
	TabsPerGuest              int `json:"tabsPerGuest"`
}

// SharedLimits are the limits shared with the Worker and overlay through overlay/limits.js.
type SharedLimits struct {
	GuestNameRunes int `json:"guestNameRunes"`
	// TakenNames are what fusen itself calls people, in lower case: nobody else goes by them.
	TakenNames         []string     `json:"takenNames"`
	CommentRunes       int          `json:"commentRunes"`
	Anchor             AnchorLimits `json:"anchor"`
	AnchorOpens        OpensLimits  `json:"anchorOpens"`
	AnchorMeasuredFrom []string     `json:"anchorMeasuredFrom"`
	Page               PageLimits   `json:"page"`
	// ReadingKilobytes bounds the text of a page that comments' places lie in.
	ReadingKilobytes int `json:"readingKilobytes"`
	// PlaceKilobytes bounds how one comment's thing is remembered in a reading.
	PlaceKilobytes int `json:"placeKilobytes"`
	// PlaceLevels bounds how deep the lists and objects of what is remembered lie in each other.
	PlaceLevels int `json:"placeLevels"`
	// PageKilobytes is how much a link is told of a page's comments before it takes no more: 2,000 of 4 KB. The Worker
	// reads no request over 32 MB, and has 128 MB of memory for all pages.
	PageKilobytes int `json:"pageKilobytes"`
	// What a photo may hold: its image, its sides in page pixels, its lines of selected words, and the key of what its
	// thing says.
	PhotoKilobytes int `json:"photoKilobytes"`
	PhotoSide      int `json:"photoSide"`
	PhotoLines     int `json:"photoLines"`
	PhotoKeyRunes  int `json:"photoKeyRunes"`
	// WaitingDays is how long after a link expires the laptop still asks the Worker for the comments left before,
	// and the Worker keeps them.
	WaitingDays int `json:"waitingDays"`
}

// Limits is SharedLimits, read once from the embedded limits.js.
var Limits = sync.OnceValue(func() SharedLimits {
	var limits SharedLimits
	readData("overlay/limits.js", &limits)
	return limits
})

func readData(name string, out any) {
	data, err := Overlay.ReadFile(name)
	if err != nil {
		panic(fmt.Sprintf("web: %s: %v", name, err))
	}
	_, value, found := bytes.Cut(data, []byte("\nexport default "))
	if !found {
		panic(fmt.Sprintf("web: %s doesn't say `export default`", name))
	}
	value = bytes.TrimSuffix(bytes.TrimSpace(value), []byte(";"))
	err = json.Unmarshal(value, out)
	if err != nil {
		panic(fmt.Sprintf("web: %s: %v", name, err))
	}
}
