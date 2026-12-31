/* The only C here: thin calls into libcurl, OpenSSL and the socket API, for what Blood has no vetted answer
   to. Every buffer belongs to the caller. All that is kept is when to give up, once the server stops. */
#include "authism.h"
#include <curl/curl.h>
#include <limits.h>
#include <netdb.h>
#include <signal.h>
#include <stdatomic.h>
#include <string.h>
#include <sys/socket.h>
#include <time.h>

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

static long long now_ms(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return (long long)t.tv_sec * 1000 + t.tv_nsec / 1000000;
}

/* When every request to a provider, and every mail, is given up. 0 is never. */
static atomic_llong last_fetch, last_mail;

void authism_give_up_fetching(int32_t in_ms) { atomic_store(&last_fetch, now_ms() + in_ms); }
void authism_give_up_mailing(int32_t in_ms) { atomic_store(&last_mail, now_ms() + in_ms); }

/* curl asks about once a second; anything but 0 ends the transfer. */
static int is_over(void *last, curl_off_t a, curl_off_t b, curl_off_t c, curl_off_t d) {
  (void)a, (void)b, (void)c, (void)d;
  long long at = atomic_load((atomic_llong *)last);
  return at != 0 && now_ms() >= at;
}

int32_t authism_net_start(void) {
  signal(SIGPIPE, SIG_IGN); /* whoever hangs up, or stops reading the log, must not end the server */
  return (int32_t)curl_global_init(CURL_GLOBAL_DEFAULT);
}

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

int32_t authism_fetch(const char *url, int32_t timeout_ms, int32_t post, const uint8_t *headers, const uint8_t *body, size_t body_len,
                      uint8_t *out, size_t size, size_t *len) {
  *len = 0;
  CURL *c = curl_easy_init();
  if (!c) return -1;
  struct answer a = {out, size, 0};
  long status = -1;
  int ok = 1;
  struct curl_slist *list = NULL;
  for (const char *h = (const char *)headers; ok && *h; h += strlen(h) + 1) {
    struct curl_slist *longer = curl_slist_append(list, h);
    ok = longer != NULL;
    if (longer) list = longer;
  }
  ok = ok && curl_easy_setopt(c, CURLOPT_URL, url) == CURLE_OK;
  ok = ok && curl_easy_setopt(c, CURLOPT_PROTOCOLS_STR, "http,https") == CURLE_OK;
  ok = ok && curl_easy_setopt(c, CURLOPT_USERAGENT, "authism") == CURLE_OK;
  ok = ok && curl_easy_setopt(c, CURLOPT_FOLLOWLOCATION, 0L) == CURLE_OK;
  ok = ok && curl_easy_setopt(c, CURLOPT_TIMEOUT_MS, (long)timeout_ms) == CURLE_OK;
  ok = ok && curl_easy_setopt(c, CURLOPT_XFERINFOFUNCTION, is_over) == CURLE_OK;
  ok = ok && curl_easy_setopt(c, CURLOPT_XFERINFODATA, &last_fetch) == CURLE_OK;
  ok = ok && curl_easy_setopt(c, CURLOPT_NOPROGRESS, 0L) == CURLE_OK;
  ok = ok && curl_easy_setopt(c, CURLOPT_NOSIGNAL, 1L) == CURLE_OK;
  ok = ok && curl_easy_setopt(c, CURLOPT_WRITEFUNCTION, take) == CURLE_OK;
  ok = ok && curl_easy_setopt(c, CURLOPT_WRITEDATA, &a) == CURLE_OK;
  if (post) {
    ok = ok && curl_easy_setopt(c, CURLOPT_POST, 1L) == CURLE_OK;
    ok = ok && curl_easy_setopt(c, CURLOPT_POSTFIELDSIZE_LARGE, (curl_off_t)body_len) == CURLE_OK;
    ok = ok && curl_easy_setopt(c, CURLOPT_COPYPOSTFIELDS, body_len ? (const char *)body : "") == CURLE_OK;
  }
  ok = ok && curl_easy_setopt(c, CURLOPT_HTTPHEADER, list) == CURLE_OK;
  if (ok && curl_easy_perform(c) == CURLE_OK) curl_easy_getinfo(c, CURLINFO_RESPONSE_CODE, &status);
  *len = a.len;
  curl_slist_free_all(list);
  curl_easy_cleanup(c);
  return (int32_t)status;
}

/* The part of OpenSSL 3 and 4 used below, copied from its headers: a Blood package can't name a folder
   for headers outside itself, and Homebrew keeps these where the compiler doesn't look. */
typedef struct bio_st BIO;
typedef struct bignum_st BIGNUM;
typedef struct engine_st ENGINE;
typedef struct evp_md_st EVP_MD;
typedef struct evp_md_ctx_st EVP_MD_CTX;
typedef struct evp_pkey_ctx_st EVP_PKEY_CTX;
typedef struct evp_pkey_st EVP_PKEY;
typedef struct ECDSA_SIG_st ECDSA_SIG;
typedef int pem_password_cb(char *buf, int size, int rwflag, void *userdata);
BIO *BIO_new_mem_buf(const void *buf, int len);
int BIO_free(BIO *a);
EVP_PKEY *PEM_read_bio_PrivateKey(BIO *out, EVP_PKEY **x, pem_password_cb *cb, void *u);
void EVP_PKEY_free(EVP_PKEY *pkey);
int EVP_PKEY_is_a(const EVP_PKEY *pkey, const char *name);
int EVP_PKEY_get_group_name(const EVP_PKEY *pkey, char *name, size_t name_sz, size_t *gname_len);
EVP_MD_CTX *EVP_MD_CTX_new(void);
void EVP_MD_CTX_free(EVP_MD_CTX *ctx);
const EVP_MD *EVP_sha256(void);
int EVP_DigestSignInit(EVP_MD_CTX *ctx, EVP_PKEY_CTX **pctx, const EVP_MD *type, ENGINE *e, EVP_PKEY *pkey);
int EVP_DigestSign(EVP_MD_CTX *ctx, unsigned char *sigret, size_t *siglen, const unsigned char *tbs, size_t tbslen);
ECDSA_SIG *d2i_ECDSA_SIG(ECDSA_SIG **sig, const unsigned char **pp, long len);
void ECDSA_SIG_free(ECDSA_SIG *sig);
const BIGNUM *ECDSA_SIG_get0_r(const ECDSA_SIG *sig);
const BIGNUM *ECDSA_SIG_get0_s(const ECDSA_SIG *sig);
int BN_bn2binpad(const BIGNUM *a, unsigned char *to, int tolen);
void ERR_clear_error(void);

int32_t authism_es256(const uint8_t *pem, size_t pem_len, const uint8_t *text, size_t text_len, uint8_t *out) {
  int done = 0;
  uint8_t der[80]; /* at most 72 for this curve */
  size_t der_len = sizeof der;
  char curve[32];
  EVP_PKEY *key = NULL;
  EVP_MD_CTX *ctx = EVP_MD_CTX_new();
  ECDSA_SIG *pair = NULL;
  BIO *file = pem_len <= INT_MAX ? BIO_new_mem_buf(pem, (int)pem_len) : NULL;
  /* The last argument is the password: without one, OpenSSL would ask at the terminal. */
  if (file) key = PEM_read_bio_PrivateKey(file, NULL, NULL, "");
  if (key && ctx && EVP_PKEY_is_a(key, "EC") && EVP_PKEY_get_group_name(key, curve, sizeof curve, NULL) == 1 &&
      strcmp(curve, "prime256v1") == 0 && EVP_DigestSignInit(ctx, NULL, EVP_sha256(), NULL, key) == 1 &&
      EVP_DigestSign(ctx, der, &der_len, text, text_len) == 1) {
    const uint8_t *at = der;
    pair = d2i_ECDSA_SIG(NULL, &at, (long)der_len);
    /* JWTs want the two numbers side by side, 32 bytes each. */
    done = pair && BN_bn2binpad(ECDSA_SIG_get0_r(pair), out, 32) == 32 && BN_bn2binpad(ECDSA_SIG_get0_s(pair), out + 32, 32) == 32;
  }
  ECDSA_SIG_free(pair);
  EVP_MD_CTX_free(ctx);
  EVP_PKEY_free(key);
  BIO_free(file);
  ERR_clear_error();
  return done ? 0 : -1;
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
                     const char *from, const char *to, const uint8_t *message, size_t message_len, int32_t *said) {
  *said = 0;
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
  if (!r) r = curl_easy_setopt(c, CURLOPT_XFERINFOFUNCTION, is_over);
  if (!r) r = curl_easy_setopt(c, CURLOPT_XFERINFODATA, &last_mail);
  if (!r) r = curl_easy_setopt(c, CURLOPT_NOPROGRESS, 0L);
  if (!r) r = curl_easy_setopt(c, CURLOPT_NOSIGNAL, 1L);
  if (!r) r = curl_easy_perform(c);
  long code = 0;
  if (r && curl_easy_getinfo(c, CURLINFO_RESPONSE_CODE, &code) == CURLE_OK && code >= 400 && code < 600) *said = (int32_t)code;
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
