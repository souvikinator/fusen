// Package address is where the owner's browser finds fusen.
package address

import "strconv"

// Host is the name the owner's browser opens fusen at.
const Host = "fusen.localhost"

// Base is fusen's address for the owner's browser, on fusen's port.
func Base(port int) string {
	return "http://" + Host + ":" + strconv.Itoa(port)
}
