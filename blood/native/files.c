/* Files that travel inside the program, so it runs from any folder. */
#include <stddef.h>
#include <stdint.h>
#include <string.h>

static const uint8_t common[] = {
#embed "../../data/common-passwords.txt"
};
static const uint8_t page[] = {
#embed "../../example/index.html"
};

static size_t copy(const uint8_t *from, size_t len, uint8_t *out, size_t size) {
  if (len <= size) memcpy(out, from, len);
  return len;
}

/* Each copies its file when `out` has room, and returns the file's length either way. */
size_t authism_common_passwords(uint8_t *out, size_t size) { return copy(common, sizeof common, out, size); }
size_t authism_page(uint8_t *out, size_t size) { return copy(page, sizeof page, out, size); }
