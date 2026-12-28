// SPDX-License-Identifier: MIT
// v3 archive interoperability. Keys and payloads travel only on private pipes.
#include <openssl/crypto.h>
#include <openssl/evp.h>
#include <openssl/rand.h>
#include <stdio.h>
#include <string.h>

enum { LIMIT = 16 * 1024 * 1024, KEY = 32, IV = 12, TAG = 16 };
static const unsigned char header[] = "IPSEC-MANAGER\0\2";
static const unsigned char legacy[] = "ike-pki-v1";
enum { HEADER = sizeof(header) - 1, OVERHEAD = HEADER + IV + TAG };

static int read_all(unsigned char **buf, size_t *used, size_t *cap, size_t limit)
{
    for (;;) {
        if (*used == *cap) {
            if (*cap == limit) return fgetc(stdin) == EOF && !ferror(stdin);
            size_t next = *cap ? *cap * 2 : 8192;
            if (next > limit) next = limit;
            unsigned char *p = OPENSSL_malloc(next + EVP_MAX_BLOCK_LENGTH);
            if (!p) return 0;
            if (*buf) {
                memcpy(p, *buf, *used);
                OPENSSL_clear_free(*buf, *cap + EVP_MAX_BLOCK_LENGTH);
            }
            *cap = next;
            *buf = p;
        }
        size_t n = fread(*buf + *used, 1, *cap - *used, stdin);
        *used += n;
        if (!n) return feof(stdin) && !ferror(stdin);
    }
}

static int emit(const unsigned char *p, size_t n)
{
    return fwrite(p, 1, n, stdout) == n;
}

static int process(int seal)
{
    unsigned char key[KEY] = {0}, nonce[IV] = {0}, tag[TAG] = {0};
    unsigned char *buf = NULL, *payload;
    const unsigned char *aad = header;
    size_t size = 0, cap = 0, aad_len = HEADER;
    int ok = 0, n = 0, final = 0;
    EVP_CIPHER_CTX *ctx = EVP_CIPHER_CTX_new();
    if (!ctx) goto done;
    if (seal) {
        if (RAND_bytes(key, KEY) != 1 || RAND_bytes(nonce, IV) != 1) goto done;
    } else if (fread(key, 1, KEY, stdin) != KEY) goto done;

    if (!read_all(&buf, &size, &cap, seal ? LIMIT - OVERHEAD : LIMIT)) goto done;
    payload = buf;
    if (!seal) {
        if (size >= HEADER && !memcmp(buf, header, HEADER)) {
            payload += HEADER;
            size -= HEADER;
        } else {
            aad = legacy;
            aad_len = sizeof(legacy) - 1;
        }
        if (size <= IV + TAG) goto done;
        memcpy(nonce, payload, IV);
        payload += IV;
        size -= IV + TAG;
        memcpy(tag, payload + size, TAG);
    }
    if (!size || EVP_CipherInit_ex(ctx, EVP_aes_256_gcm(), NULL, key, nonce, seal) != 1 ||
        EVP_CipherUpdate(ctx, NULL, &n, aad, (int)aad_len) != 1 ||
        EVP_CipherUpdate(ctx, payload, &n, payload, (int)size) != 1 || n != (int)size)
        goto done;
    if (!seal && EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_GCM_SET_TAG, TAG, tag) != 1) goto done;
    // No bytes are released until OpenSSL authenticates the complete input.
    if (EVP_CipherFinal_ex(ctx, payload + n, &final) != 1 || final != 0) goto done;
    if (seal) {
        if (EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_GCM_GET_TAG, TAG, tag) != 1) goto done;
        if (!emit(key, KEY) || !emit(header, HEADER) || !emit(nonce, IV)) goto done;
    }
    ok = emit(payload, size) && (!seal || emit(tag, TAG)) && fflush(stdout) == 0;
done:
    OPENSSL_cleanse(key, sizeof(key));
    OPENSSL_cleanse(tag, sizeof(tag));
    OPENSSL_clear_free(buf, cap + EVP_MAX_BLOCK_LENGTH);
    EVP_CIPHER_CTX_free(ctx);
    return ok ? 0 : 1;
}

int main(int argc, char **argv)
{
    if (argc != 2) return 2;
    if (!strcmp(argv[1], "seal")) return process(1);
    if (!strcmp(argv[1], "open")) return process(0);
    return 2;
}
