#ifndef AUTHISM_H
#define AUTHISM_H
#include <stddef.h>
#include <stdint.h>

/* Who is at the other end of a connection, as text. Returns its length, 0 when nobody can say. */
size_t authism_peer(int32_t fd, uint8_t *out, size_t size);

/* Once, before any thread starts. Returns 0 when it worked. */
int32_t authism_net_start(void);

/* Once the server stops: after this long, every request to a provider ends, and every mail. */
void authism_give_up_fetching(int32_t in_ms);
void authism_give_up_mailing(int32_t in_ms);

/* One request to a provider. `headers` are lines that each end in a zero, and one more zero after the last.
   Returns the status, or -1 for any trouble: too slow, too big, no connection, a bad certificate. */
int32_t authism_fetch(const char *url, int32_t timeout_ms, int32_t post, const uint8_t *headers, const uint8_t *body, size_t body_len,
                      uint8_t *out, size_t size, size_t *len);

/* Signs with a P-256 key in PEM, as JWTs do it (ES256). `out` holds 64 bytes. Returns 0 when it worked. */
int32_t authism_es256(const uint8_t *pem, size_t pem_len, const uint8_t *text, size_t text_len, uint8_t *out);

/* Hands one finished message to the mail server. Returns 0, or curl's number for what went wrong. `said` is the mail server's
   code when it refused, such as 550, and else 0. */
int32_t authism_mail(const char *url, int32_t starttls, const char *user, const char *password,
                     const char *from, const char *to, const uint8_t *message, size_t message_len, int32_t *said);

/* That number in words. Returns their length. */
size_t authism_mail_error(int32_t code, uint8_t *out, size_t size);
#endif
