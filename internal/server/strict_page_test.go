package server

import (
	"net/http"
	"strings"
	"testing"
)

func TestAPageThatLimitsItsScriptsLetsTheProbeInForEveryViewer(t *testing.T) {
	t.Parallel()
	h := newSharingHarness(t)
	worker := newFakeWorker(t)
	worker.connect(h.server)
	id := h.open("strict.html", `<head><meta http-equiv="Content-Security-Policy" content="script-src 'sha256-a='"></head><body><p>x</p></body>`)
	_, out := h.publish(id, targetWifi, targetCloudflare)

	_, _, owned := h.getContent(h.contentPath(id))
	status, shared := newGuest(t, out.link()).request("GET", "content", nil)
	if status != http.StatusOK {
		t.Fatalf("a guest gets %d", status)
	}
	wifi, _, _ := strings.Cut(out.link(), "/s/")
	for viewer, test := range map[string]struct{ page, origin string }{
		"the owner":               {owned, h.content.URL},
		"a guest on the wifi":     {string(shared), wifi},
		"a guest over Cloudflare": {worker.page(id).content, worker.url},
	} {
		if !strings.Contains(test.page, `content="script-src &#39;sha256-a=&#39; `+test.origin+`/_fusen/"`) {
			t.Errorf("%s gets a page that blocks the probe:\n%s", viewer, test.page)
		}
	}
}
