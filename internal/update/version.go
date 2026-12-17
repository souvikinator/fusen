// Package update finds newer releases of fusen and fetches their builds.
package update

import (
	"regexp"
	"strconv"
)

var releaseVersion = regexp.MustCompile(`^v(\d+)\.(\d+)\.(\d+)$`)

// IsRelease reports whether version is exactly vMAJOR.MINOR.PATCH.
func IsRelease(version string) bool {
	_, ok := parse(version)
	return ok
}

// IsNewer reports whether latest is a later release than current; non-releases never are.
func IsNewer(latest, current string) bool {
	newest, ok := parse(latest)
	if !ok {
		return false
	}
	running, ok := parse(current)
	if !ok {
		return false
	}
	for i := range newest {
		if newest[i] != running[i] {
			return newest[i] > running[i]
		}
	}
	return false
}

func parse(version string) ([3]int, bool) {
	var numbers [3]int
	match := releaseVersion.FindStringSubmatch(version)
	if match == nil {
		return numbers, false
	}
	for i := range numbers {
		number, err := strconv.Atoi(match[i+1])
		if err != nil {
			return numbers, false
		}
		numbers[i] = number
	}
	return numbers, true
}
