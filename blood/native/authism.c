/* The only C here: thin calls into libcurl and the socket API, for what Blood has no vetted answer
   to. Every buffer belongs to the caller, and nothing is kept between calls. */
#include "authism.h"
#include <curl/curl.h>
#include <netdb.h>
#include <string.h>
#include <sys/socket.h>

size_t authism_peer(int32_t fd, uint8_t *out, size_t size) {
  struct sockaddr_storage address;
  socklen_t len = sizeof address;
  if (getpeername(fd, (struct sockaddr *)&address, &len) != 0) return 0;
  if (address.ss_family != AF_INET && address.ss_family != AF_INET6) return 0;
  char text[NI_MAXHOST];
  if (getnameinfo((struct sockaddr *)&address, len, text, sizeof text, NULL, 0, NI_NUMERICHOST) != 0) return 0;
  size_t n = strcspn(text, "%"); /* fe80::1%en0 */
  if (n > size) return 0;
  memcpy(out, text, n);
  return n;
}

int32_t authism_net_start(void) { return (int32_t)curl_global_init(CURL_GLOBAL_DEFAULT); }

struct answer {
  uint8_t *out;
  size_t size, len;
};

static size_t take(char *data, size_t one, size_t count, void *into) {
  struct answer *a = into;
  size_t n = one * count;
  if (n > a->size - a->len) return 0; /* too big: curl stops here */
  memcpy(a->out + a->len, data, n);
  a->len += n;
  return n;
}

int32_t authism_fetch(const char *url, const uint8_t *form, size_t form_len, const char *bearer,
                      uint8_t *out, size_t size, size_t *len) {
  *len = 0;
  CURL *c = curl_easy_init();
  if (!c) return -1;
  struct answer a = {out, size, 0};
  struct curl_slist *headers = curl_slist_append(NULL, "Accept: application/json");
  long status = -1;
  int ok = headers != NULL;
  ok = ok && curl_easy_setopt(c, CURLOPT_URL, url) == CURLE_OK;
  ok = ok && curl_easy_setopt(c, CURLOPT_PROTOCOLS_STR, "http,https") == CURLE_OK;
  ok = ok && curl_easy_setopt(c, CURLOPT_HTTPHEADER, headers) == CURLE_OK;
  ok = ok && curl_easy_setopt(c, CURLOPT_USERAGENT, "authism") == CURLE_OK;
  ok = ok && curl_easy_setopt(c, CURLOPT_FOLLOWLOCATION, 0L) == CURLE_OK;
  ok = ok && curl_easy_setopt(c, CURLOPT_TIMEOUT_MS, 10000L) == CURLE_OK;
  ok = ok && curl_easy_setopt(c, CURLOPT_NOSIGNAL, 1L) == CURLE_OK;
  ok = ok && curl_easy_setopt(c, CURLOPT_WRITEFUNCTION, take) == CURLE_OK;
  ok = ok && curl_easy_setopt(c, CURLOPT_WRITEDATA, &a) == CURLE_OK;
  if (form_len > 0) {
    ok = ok && curl_easy_setopt(c, CURLOPT_POSTFIELDSIZE_LARGE, (curl_off_t)form_len) == CURLE_OK;
    ok = ok && curl_easy_setopt(c, CURLOPT_COPYPOSTFIELDS, form) == CURLE_OK;
  }
  if (bearer[0]) {
    ok = ok && curl_easy_setopt(c, CURLOPT_HTTPAUTH, CURLAUTH_BEARER) == CURLE_OK;
    ok = ok && curl_easy_setopt(c, CURLOPT_XOAUTH2_BEARER, bearer) == CURLE_OK;
  }
  if (ok && curl_easy_perform(c) == CURLE_OK) curl_easy_getinfo(c, CURLINFO_RESPONSE_CODE, &status);
  *len = a.len;
  curl_slist_free_all(headers);
  curl_easy_cleanup(c);
  return (int32_t)status;
}

struct message {
  const uint8_t *data;
  size_t len;
};

static size_t give(char *into, size_t one, size_t count, void *from) {
  struct message *m = from;
  size_t n = one * count < m->len ? one * count : m->len;
  memcpy(into, m->data, n);
  m->data += n;
  m->len -= n;
  return n;
}

int32_t authism_mail(const char *url, int32_t starttls, const char *user, const char *password,
                     const char *from, const char *to, const uint8_t *message, size_t message_len) {
  CURL *c = curl_easy_init();
  if (!c) return CURLE_FAILED_INIT;
  struct message m = {message, message_len};
  struct curl_slist *people = curl_slist_append(NULL, to);
  CURLcode r = people ? CURLE_OK : CURLE_OUT_OF_MEMORY;
  if (!r) r = curl_easy_setopt(c, CURLOPT_URL, url);
  if (!r) r = curl_easy_setopt(c, CURLOPT_PROTOCOLS_STR, "smtp,smtps");
  /* Not "try": without TLS nothing is sent. */
  if (!r && starttls) r = curl_easy_setopt(c, CURLOPT_USE_SSL, (long)CURLUSESSL_ALL);
  if (!r && user[0]) r = curl_easy_setopt(c, CURLOPT_USERNAME, user);
  if (!r && user[0]) r = curl_easy_setopt(c, CURLOPT_PASSWORD, password);
  if (!r) r = curl_easy_setopt(c, CURLOPT_MAIL_FROM, from);
  if (!r) r = curl_easy_setopt(c, CURLOPT_MAIL_RCPT, people);
  if (!r) r = curl_easy_setopt(c, CURLOPT_READFUNCTION, give);
  if (!r) r = curl_easy_setopt(c, CURLOPT_READDATA, &m);
  if (!r) r = curl_easy_setopt(c, CURLOPT_UPLOAD, 1L);
  if (!r) r = curl_easy_setopt(c, CURLOPT_TIMEOUT_MS, 30000L);
  if (!r) r = curl_easy_setopt(c, CURLOPT_NOSIGNAL, 1L);
  if (!r) r = curl_easy_perform(c);
  curl_slist_free_all(people);
  curl_easy_cleanup(c);
  return (int32_t)r;
}

size_t authism_mail_error(int32_t code, uint8_t *out, size_t size) {
  const char *words = curl_easy_strerror((CURLcode)code);
  size_t n = strlen(words) < size ? strlen(words) : size;
  memcpy(out, words, n);
  return n;
}
