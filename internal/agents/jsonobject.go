package agents

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
)

var errNotObject = errors.New("not a JSON object")

type object []member

type member struct {
	Key   string
	Value json.RawMessage
}

func (o *object) UnmarshalJSON(data []byte) error {
	decoder := json.NewDecoder(bytes.NewReader(data))
	token, err := decoder.Token()
	if err != nil || token != json.Delim('{') {
		return errNotObject
	}
	*o = nil
	for decoder.More() {
		token, err := decoder.Token()
		if err != nil {
			return fmt.Errorf("read key: %w", err)
		}
		key, ok := token.(string)
		if !ok {
			return errNotObject
		}
		var value json.RawMessage
		err = decoder.Decode(&value)
		if err != nil {
			return fmt.Errorf("read %q: %w", key, err)
		}
		*o = append(*o, member{Key: key, Value: value})
	}
	return nil
}

func (o *object) MarshalJSON() ([]byte, error) {
	var out bytes.Buffer
	out.WriteByte('{')
	for i, m := range *o {
		if i > 0 {
			out.WriteByte(',')
		}
		key, err := marshal(m.Key)
		if err != nil {
			return nil, fmt.Errorf("write key: %w", err)
		}
		out.Write(key)
		out.WriteByte(':')
		out.Write(m.Value)
	}
	out.WriteByte('}')
	return out.Bytes(), nil
}

// marshal writes value as JSON for a file people read. json.Marshal is for JSON inside HTML: it turns the && of a hook's
// command into \u0026\u0026.
func marshal(value any) ([]byte, error) {
	var out bytes.Buffer
	encoder := json.NewEncoder(&out)
	encoder.SetEscapeHTML(false)
	err := encoder.Encode(value)
	if err != nil {
		return nil, fmt.Errorf("encode JSON: %w", err)
	}
	return bytes.TrimSuffix(out.Bytes(), []byte("\n")), nil
}

// saysTheSame compares two JSON texts by what they say: the order of an object's fields doesn't count.
func saysTheSame(a, b []byte) (bool, error) {
	var left, right any
	err := errors.Join(json.Unmarshal(a, &left), json.Unmarshal(b, &right))
	if err != nil {
		return false, fmt.Errorf("parse JSON: %w", err)
	}
	return reflect.DeepEqual(left, right), nil
}

func (o *object) get(key string) json.RawMessage {
	for _, m := range *o {
		if m.Key == key {
			return m.Value
		}
	}
	return nil
}

func (o *object) set(key string, value json.RawMessage) {
	for i := range *o {
		if (*o)[i].Key == key {
			(*o)[i].Value = value
			return
		}
	}
	*o = append(*o, member{Key: key, Value: value})
}

func parseObject(data []byte) (*object, error) {
	o := &object{}
	if len(bytes.TrimSpace(data)) == 0 {
		return o, nil
	}
	err := json.Unmarshal(data, o)
	if err != nil {
		return nil, fmt.Errorf("parse JSON object: %w", err)
	}
	return o, nil
}
