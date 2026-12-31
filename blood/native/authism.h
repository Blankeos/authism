#ifndef AUTHISM_H
#define AUTHISM_H
#include <stddef.h>
#include <stdint.h>

/* Who is at the other end of a connection, as text. Returns its length, 0 when nobody can say. */
size_t authism_peer(int32_t fd, uint8_t *out, size_t size);

/* Once, before any thread starts. Returns 0 when it worked. */
int32_t authism_net_start(void);

/* One request to a provider. `form` empty: a GET. `bearer` empty: no Authorization.
   Returns the status, or -1 for any trouble: too slow, too big, no connection, a bad certificate. */
int32_t authism_fetch(const char *url, const uint8_t *form, size_t form_len, const char *bearer,
                      uint8_t *out, size_t size, size_t *len);

/* Hands one finished message to the mail server. Returns 0, or curl's number for what went wrong. */
int32_t authism_mail(const char *url, int32_t starttls, const char *user, const char *password,
                     const char *from, const char *to, const uint8_t *message, size_t message_len);

/* That number in words. Returns their length. */
size_t authism_mail_error(int32_t code, uint8_t *out, size_t size);
#endif
