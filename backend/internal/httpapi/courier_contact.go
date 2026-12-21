package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"time"

	"github.com/eqwertyry121/TL/backend/internal/core"
	"github.com/eqwertyry121/TL/backend/internal/store"
)

type contactResult struct {
	Status string `json:"status"`
	BotURL string `json:"bot_url,omitempty"`
}

func (s *Server) courierContact(w http.ResponseWriter, r *http.Request) {
	sess := mustSession(r)
	if sess.ActiveRole != core.RoleCourier {
		writeError(w, core.ErrForbidden)
		return
	}
	id, err := parseUUIDParam(r, "id")
	var req struct {
		Action string `json:"action"`
	}
	if err != nil || decodeJSON(r, &req) != nil || (req.Action != "profile" && req.Action != "request") {
		writeError(w, core.ErrInvalidInput)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 9*time.Second)
	defer cancel()
	target, err := s.store.CourierContact(ctx, sess, id)
	if err != nil {
		writeError(w, err)
		return
	}
	// The request button notifies the customer, so limit repeats for each order.
	if !s.publicRateLimiter.allow("contact:"+id.String()+":"+req.Action, s.now(), rateLimitPolicy{limit: 1, window: time.Minute}) {
		writeJSON(w, http.StatusTooManyRequests, map[string]any{"error": map[string]string{"code": "RATE_LIMITED", "message_key": "rate_limited"}})
		return
	}
	writeJSON(w, http.StatusOK, s.contactThroughBot(ctx, sess, target, req.Action))
}

var contactUsername = regexp.MustCompile(`^[A-Za-z0-9_]{1,32}$`)

// tg://user is a Bot API mention. It must never be opened directly by the Mini App.
// Use the client bot, where the guest has interacted, not a different staff bot.
func (s *Server) profileButtonURL(ctx context.Context, id int64) string {
	data, _ := json.Marshal(map[string]int64{"chat_id": id})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://api.telegram.org/bot"+s.cfg.ClientBotToken+"/getChat", bytes.NewReader(data))
	if err != nil {
		return ""
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := s.telegramClient().Do(req)
	if err != nil {
		return ""
	}
	defer res.Body.Close()
	var chat struct {
		OK     bool `json:"ok"`
		Result struct {
			ID       int64  `json:"id"`
			Type     string `json:"type"`
			Username string `json:"username"`
			Private  bool   `json:"has_private_forwards"`
		} `json:"result"`
	}
	if res.StatusCode != http.StatusOK || json.NewDecoder(res.Body).Decode(&chat) != nil || !chat.OK || chat.Result.ID != id || chat.Result.Type != "private" {
		return ""
	}
	if contactUsername.MatchString(chat.Result.Username) {
		return "https://t.me/" + chat.Result.Username
	}
	if chat.Result.Private {
		return ""
	}
	return fmt.Sprintf("tg://user?id=%d", id)
}

func (s *Server) contactThroughBot(ctx context.Context, courier core.Session, client store.CourierContact, action string) contactResult {
	courierID := courier.TelegramUserID
	if courierID == client.ClientID || courierID <= 0 || client.ClientID <= 0 || s.cfg.NotificationDryRun ||
		(s.cfg.DevSandboxMode && (!s.isDevSandboxAllowedTelegramID(courierID) || !s.isDevSandboxAllowedTelegramID(client.ClientID))) {
		return contactResult{Status: "preview"}
	}
	to, profile := courierID, client.ClientID
	label, text := "Открыть профиль клиента", fmt.Sprintf("Заказ №%d. Откройте профиль и нажмите «Написать».", client.Number)
	if action == "request" {
		to, profile = client.ClientID, courierID
		switch client.Locale {
		case "en":
			label, text = "Message the courier", fmt.Sprintf("Your courier needs to contact you about order #%d. Please message them on Telegram.", client.Number)
		case "sr":
			label, text = "Pišite dostavljaču", fmt.Sprintf("Dostavljač želi da vas kontaktira u vezi sa porudžbinom br. %d. Pošaljite mu poruku.", client.Number)
		default:
			label, text = "Написать курьеру", fmt.Sprintf("Курьер хочет уточнить детали заказа №%d. Пожалуйста, напишите ему в Telegram.", client.Number)
		}
	}
	url := s.profileButtonURL(ctx, profile)
	// A courier who signs in through the staff bot may be unknown to the client bot.
	// Use only the courier's authenticated Telegram username for the reverse link.
	if url == "" && action == "request" && contactUsername.MatchString(courier.Username) {
		url = "https://t.me/" + courier.Username
	}
	result := contactResult{Status: "requested"}
	var keyboard any
	if url != "" {
		keyboard = map[string]any{"inline_keyboard": [][]map[string]string{{{"text": label, "url": url}}}}
	}
	if action == "profile" {
		if url == "" {
			return contactResult{Status: "unavailable"}
		}
		result = contactResult{Status: "sent", BotURL: clientBotURL(s.cfg.ClientBotUsername)}
	} else if url == "" {
		result.Status = "username_requested"
		switch client.Locale {
		case "en":
			text = fmt.Sprintf("Your courier needs to contact you about order #%d. Please set a username in Telegram settings and reopen Tako Lako.", client.Number)
		case "sr":
			text = fmt.Sprintf("Dostavljač želi da vas kontaktira u vezi sa porudžbinom br. %d. Podesite korisničko ime u Telegramu i ponovo otvorite Tako Lako.", client.Number)
		default:
			text = fmt.Sprintf("Курьер хочет уточнить детали заказа №%d. Чтобы он мог вам написать, задайте имя пользователя в настройках Telegram и заново откройте Tako Lako.", client.Number)
		}
	} else {
		switch client.Locale {
		case "en":
			text += "\nIf the button does not work, set a Telegram username and reopen Tako Lako."
		case "sr":
			text += "\nAko dugme ne radi, podesite korisničko ime u Telegramu i ponovo otvorite Tako Lako."
		default:
			text += "\nЕсли кнопка не сработает, задайте имя пользователя в настройках Telegram и заново откройте Tako Lako."
		}
	}
	messageID, err := s.sendClientBotMessage(ctx, to, text, keyboard)
	if err != nil || messageID <= 0 {
		// A courier who hasn't started the client bot can open it and retry.
		result.Status = "failed"
	}
	return result
}
