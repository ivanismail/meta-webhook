# meta-webhook

## Forward incoming Meta messages

The Meta webhook `POST /` forwards incoming `messages` events to the configured
application webhook. It looks up `session_id` using the incoming
`metadata.phone_number_id` in `whatsapp_sessions`. Delivery/read status events
are acknowledged without forwarding. Outgoing messages from another device are
forwarded from `smb_message_echoes` too, using the recipient as `data.from`,
`data.type: "out"`, and `data.fromMe: true`.

Set `INBOUND_WEBHOOK_API_KEY` to the API key for the receiver. The receiver URL
defaults to `https://localhost/api/whatsapp/webhook` and can be
overridden with `INBOUND_WEBHOOK_URL`. The endpoint must respond with JSON
containing `"status": true`; unsuccessful forwarding returns HTTP 500 to Meta
so the event can be retried.

Forwarded message fields map from Meta as follows: `from` from the sender,
`to` from `metadata.display_phone_number`, `body` from the text or media
caption, `type` from the message type, `t` from the Unix timestamp, and
`pushName` from the matching contact profile. Incoming image, document, video,
and audio files are downloaded from the Graph API and saved under
`uploads/whatsapp/<session_id>/<media-type>/` (`images/` for images).
Their `data.media_url` points to the matching local `/uploads/...` path; the
temporary Meta URL is never forwarded.
Files are validated against the supported MIME types and are limited to 10 MiB
by default. Set `WHATSAPP_MEDIA_MAX_BYTES` to change the limit. The `uploads`
directory is served by this Node.js app and should be persisted/backed up.

Account updates match `whatsapp_sessions` by `owner_business_id`, filling rows
whose `waba_id` is empty and updating rows already associated with that WABA.
This allows one business to have multiple WABAs without overwriting existing
associations. The existing Embedded Signup integration must save
`session_id`, `phone_number_id`, and `owner_business_id`. The webhook records
`waba_id`, sets `signup_status` to `terms_signed`, `connected`, or
`disconnected`, and sets `terms_signed_at` for `MM_LITE_TERMS_SIGNED`. If no
row matches, the webhook returns HTTP 500 so the missing mapping is visible
and Meta may retry the event.

## Send a WhatsApp message

`POST /send-message` looks up the session's `phone_number_id` in
`whatsapp_sessions` and sends a text message through the WhatsApp Graph API.
Use a unique `session` for each WhatsApp number; ambiguous mappings return
HTTP 409 instead of silently selecting the first number. The API also accepts
`session_id` as an alias.

Configure these environment variables before starting the app:

- `WHATSAPP_ACCESS_TOKEN`: WhatsApp Cloud API access token.
- `WHATSAPP_MEDIA_MAX_BYTES`: optional maximum incoming media size in bytes
  (defaults to `10485760`, or 10 MiB).
- `MYSQL_PASSWORD`: password for the MySQL user (may be empty if the account has
  no password).
- `MYSQL_HOST`, `MYSQL_USER`, `MYSQL_DATABASE`: optional; default to
  `localhost`, `root`, and `wa`.

The database table must have `session_id` and `phone_number_id` columns. Install
dependencies with `npm install`, then start the server with `npm start`.

Request body:

```json
{
  "session": "tenant-4-customer-service",
  "number": "6282113032503",
  "message": "Halo"
}
```

The request uses `session` to select the sending WhatsApp number, `number` as
the recipient, and `message` as the text body.

## Send an image

`POST /send-media` sends an image using the `media` HTTPS URL. The `message`
value is used as the image caption.

```json
{
  "session": "tenant-1-customer-service",
  "number": "6282113032503",
  "message": "test bro",
  "media": "https://picsum.photos/id/237/1200/800.jpg"
}
```
