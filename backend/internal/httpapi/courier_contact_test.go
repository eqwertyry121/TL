package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/eqwertyry121/TL/backend/internal/config"
	"github.com/eqwertyry121/TL/backend/internal/core"
	"github.com/eqwertyry121/TL/backend/internal/store"
)

type contactTransport func(*http.Request) (*http.Response, error)

func (f contactTransport) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

func TestCourierContactBotAPI(t *testing.T) {
	for _, tc := range []struct {
		name, action, chat, username, wantStatus, wantURL string
		blocked                                           bool
	}{
		{"without username", "profile", "", "", "sent", "tg://user?id=222", false},
		{"updated username", "profile", `,"username":"guest_new"`, "", "sent", "https://t.me/guest_new", false},
		{"hidden forwards", "profile", `,"has_private_forwards":true`, "", "unavailable", "", false},
		{"unknown guest", "profile", "missing", "", "unavailable", "", false},
		{"reverse link by id", "request", "", "", "requested", "tg://user?id=111", false},
		{"courier signed in through staff bot", "request", "missing", "test_courier", "requested", "https://t.me/test_courier", false},
		{"both private", "request", `,"has_private_forwards":true`, "", "username_requested", "", false},
		{"guest blocked bot", "request", "", "", "failed", "tg://user?id=111", true},
		{"cannot send profile", "profile", "", "", "failed", "tg://user?id=222", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			courier := core.Session{ActiveRole: core.RoleCourier, TelegramUserID: 111, Username: tc.username}
			customer := store.CourierContact{ClientID: 222, Number: 42, Locale: "ru"}
			profile, to := 222, 111
			if tc.action == "request" {
				profile, to = to, profile
			}
			lookups, sends := 0, 0
			s := &Server{cfg: config.Config{ClientBotToken: "fake", ClientBotUsername: "test_client_bot", DevSandboxMode: true, DevSandboxAllowedIDs: []int64{111, 222}}}
			s.telegramHTTPClient = &http.Client{Transport: contactTransport(func(r *http.Request) (*http.Response, error) {
				var body struct {
					ID     int    `json:"chat_id"`
					Text   string `json:"text"`
					Markup *struct {
						Buttons [][]struct {
							URL string `json:"url"`
						} `json:"inline_keyboard"`
					} `json:"reply_markup"`
				}
				if r.URL.Host != "api.telegram.org" || r.Method != http.MethodPost || json.NewDecoder(r.Body).Decode(&body) != nil {
					t.Fatal("invalid Telegram request")
				}
				raw, code := "", 200
				switch r.URL.Path {
				case "/botfake/getChat":
					lookups++
					if body.ID != profile {
						t.Fatal("looked up the wrong user")
					}
					raw = fmt.Sprintf(`{"ok":true,"result":{"id":%d,"type":"private"%s}}`, profile, tc.chat)
					if tc.chat == "missing" {
						raw, code = `{"ok":false}`, 400
					}
				case "/botfake/sendMessage":
					sends++
					if body.ID != to || !strings.Contains(body.Text, "42") || strings.Contains(body.Text, "tg://") {
						t.Fatal("wrong recipient or message")
					}
					if tc.wantURL == "" {
						if body.Markup != nil || !strings.Contains(body.Text, "имя пользователя") {
							t.Fatal("unusable fallback")
						}
					} else if body.Markup == nil || len(body.Markup.Buttons) != 1 || len(body.Markup.Buttons[0]) != 1 || body.Markup.Buttons[0][0].URL != tc.wantURL {
						t.Fatal("wrong inline profile button")
					}
					raw = `{"ok":true,"result":{"message_id":19}}`
					if tc.blocked {
						raw, code = `{"ok":false}`, 403
					}
				default:
					t.Fatal("unanticipated Telegram method")
				}
				return &http.Response{StatusCode: code, Body: io.NopCloser(strings.NewReader(raw))}, nil
			})}
			result := s.contactThroughBot(context.Background(), courier, customer, tc.action)
			wantBotLink := tc.action == "profile" && tc.wantStatus != "unavailable"
			if result.Status != tc.wantStatus || (result.BotURL == "https://t.me/test_client_bot") != wantBotLink {
				t.Fatalf("result: %+v", result)
			}
			wantSends := 1
			if tc.wantStatus == "unavailable" {
				wantSends = 0
			}
			if lookups != 1 || sends != wantSends {
				t.Fatalf("lookups=%d sends=%d", lookups, sends)
			}
		})
	}
}

func TestCourierContactSandboxNeverMessagesOutsiders(t *testing.T) {
	s := Server{cfg: config.Config{DevSandboxMode: true, DevSandboxAllowedIDs: []int64{111, 222}}}
	s.telegramHTTPClient = &http.Client{Transport: contactTransport(func(*http.Request) (*http.Response, error) { t.Fatal("unexpected live request"); return nil, nil })}
	for _, pair := range [][2]int64{{111, 999}, {999, 222}, {111, 111}, {0, 222}, {111, 222}} {
		s.cfg.NotificationDryRun = pair[0] == 111 && pair[1] == 222
		if result := s.contactThroughBot(context.Background(), core.Session{TelegramUserID: pair[0]}, store.CourierContact{ClientID: pair[1]}, "request"); result.Status != "preview" {
			t.Fatal(result.Status)
		}
	}
}
