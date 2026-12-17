package server

import (
	"crypto/rand"
	"net/http"

	"github.com/souvikinator/fusen/internal/people"
)

func (s *Server) peopleHere(pageID string) []people.Person {
	return s.hub.present(pageID, guestTopic(pageID))
}

func (s *Server) peopleSeen(pageID, key string) []people.Person {
	return people.Seen(key, s.peopleHere(pageID), s.cloudSync.awayOn(pageID))
}

func (s *Server) peopleChanged(pageID string, who *subscriber) {
	s.tellPeople(pageID, who)
	s.cloudSync.changed()
}

func (s *Server) tellPeople(pageID string, except *subscriber) {
	s.hub.publishExcept(pageID, eventPeople, except)
	s.hub.publishExcept(guestTopic(pageID), eventPeople, except)
}

func (s *Server) wifiGuest(r *http.Request) people.Person {
	id := s.guestID(r)
	if id == "" {
		id = rand.Text()
	}
	return people.Guest(id, guestName(r.URL.Query().Get("name")), people.AtWifi)
}
