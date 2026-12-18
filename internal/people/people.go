// Package people tracks who has a page open.
package people

import (
	"crypto/sha256"
	"encoding/hex"
)

// Role is who a person is to a page.
type Role string

// Roles a person can have.
const (
	RoleOwner Role = "owner"
	RoleGuest Role = "guest"
)

// Places a person can be.
const (
	AtLaptop     = "laptop"
	AtPhone      = "phone"
	AtWifi       = "wifi"
	AtCloudflare = "cloudflare"
)

// OwnerKey is the owner's key on every device.
const OwnerKey = "owner"

const keyBytes = 6

// Person is someone with a page open.
type Person struct {
	Key   string `json:"key"`
	Name  string `json:"name,omitempty"`
	Role  Role   `json:"role"`
	Where string `json:"where"`
}

// Owner is the owner, at where.
func Owner(where string) Person {
	return Person{Key: OwnerKey, Role: RoleOwner, Where: where}
}

// Guest is the guest known by id, at where.
func Guest(id, name, where string) Person {
	return Person{Key: KeyOf(id), Name: name, Role: RoleGuest, Where: where}
}

// KeyOf is a stable key for a guest id that does not reveal it.
func KeyOf(id string) string {
	sum := sha256.Sum256([]byte("fusen person\x00" + id))
	return hex.EncodeToString(sum[:keyBytes])
}

// Seen is everyone in lists once, in order, except the viewer with key.
func Seen(key string, lists ...[]Person) []Person {
	seen := []Person{}
	met := map[string]bool{key: true}
	for _, list := range lists {
		for _, person := range list {
			if met[person.Key] {
				continue
			}
			met[person.Key] = true
			seen = append(seen, person)
		}
	}
	return seen
}
