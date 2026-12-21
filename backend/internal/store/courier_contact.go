package store

import (
	"context"
	"errors"

	"github.com/eqwertyry121/TL/backend/internal/core"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type CourierContact struct {
	ClientID int64
	Number   int
	Locale   string
}

// Resolve both ends on the server. No Telegram ID or message text comes from the browser.
func (s *Store) CourierContact(ctx context.Context, sess core.Session, orderID uuid.UUID) (CourierContact, error) {
	if sess.ActiveRole != core.RoleCourier {
		return CourierContact{}, core.ErrForbidden
	}
	var target CourierContact
	err := s.pool.QueryRow(ctx, `
    SELECT u.telegram_user_id, o.public_number, o.locale FROM orders o
    JOIN users u ON u.id=o.client_user_id
    WHERE o.id=$1 AND o.fulfillment_type='delivery' AND o.fulfillment_status='OUT_FOR_DELIVERY'
  `, orderID).Scan(&target.ClientID, &target.Number, &target.Locale)
	if errors.Is(err, pgx.ErrNoRows) {
		return CourierContact{}, core.ErrOrderStatusConflict
	}
	return target, err
}
