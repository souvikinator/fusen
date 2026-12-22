package codexapp

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"time"

	"golang.org/x/net/websocket"
)

// wire carries a connection's messages, one JSON value at a time.
type wire interface {
	send(value any) error
	receive(into any) error
	setReadDeadline(deadline time.Time) error
	close() error
}

// socketWire is the websocket to the daemon.
type socketWire struct {
	ws      *websocket.Conn
	unwatch func() bool // stops the hang-up that waits for the connection's context to end
}

func (w *socketWire) send(value any) error { return wrapped(websocket.JSON.Send(w.ws, value)) }

func (w *socketWire) receive(into any) error { return wrapped(websocket.JSON.Receive(w.ws, into)) }

func (w *socketWire) setReadDeadline(deadline time.Time) error {
	return wrapped(w.ws.SetReadDeadline(deadline))
}

func (w *socketWire) close() error {
	w.unwatch()
	return wrapped(w.ws.Close())
}

// childWire is the stdin and stdout of an app-server fusen runs itself.
type childWire struct {
	server     *exec.Cmd
	requests   io.WriteCloser
	output     io.Reader // the server's stdout, which replies reads
	replies    *json.Decoder
	complaints bytes.Buffer // what the server wrote to stderr
}

func (w *childWire) send(value any) error { return wrapped(json.NewEncoder(w.requests).Encode(value)) }

func (w *childWire) receive(into any) error { return wrapped(w.replies.Decode(into)) }

var errNoDeadline = errors.New("an app-server over stdio is not watched")

func (*childWire) setReadDeadline(time.Time) error { return errNoDeadline }

// close hangs up, which ends the server, and says what it complained about if it ended badly. Whatever the server
// still writes is read first: it can't end while that waits, and Wait closes the pipe.
func (w *childWire) close() error {
	hungUp := w.requests.Close()
	_, drained := io.Copy(io.Discard, w.output)
	err := errors.Join(hungUp, drained, w.server.Wait())
	if err != nil {
		return fmt.Errorf("%w: %s", err, bytes.TrimSpace(w.complaints.Bytes()))
	}
	return nil
}

func wrapped(err error) error {
	if err != nil {
		return fmt.Errorf("app-server connection: %w", err)
	}
	return nil
}
