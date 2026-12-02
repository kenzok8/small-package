// SPDX-License-Identifier: Apache-2.0
#include <stdio.h>
#include <string.h>

#include <openssl/crypto.h>
#include <openssl/evp.h>
#include <openssl/rand.h>

#define IV_SIZE 12
#define TAG_SIZE 16
#define MAX_PAYLOAD 4096

static const EVP_CIPHER *read_key(unsigned char key[34])
{
	char *end;
	size_t len;

	if (!fgets((char *)key, 34, stdin) || !(end = strchr((char *)key, '\n')))
		return NULL;

	len = (size_t)(end - (char *)key);
	for (size_t i = 0; i < len; i++) {
		if (key[i] < ' ' || key[i] > '~')
			return NULL;
	}

	switch (len) {
	case 16: return EVP_aes_128_gcm();
	case 24: return EVP_aes_192_gcm();
	case 32: return EVP_aes_256_gcm();
	default: return NULL;
	}
}

int main(void)
{
	static const char alphabet[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
	unsigned char key[34];
	unsigned char iv[IV_SIZE + 1] = {0};
	unsigned char payload[MAX_PAYLOAD + 1];
	unsigned char encrypted[MAX_PAYLOAD + EVP_MAX_BLOCK_LENGTH + TAG_SIZE];
	unsigned char base64[4 * ((sizeof(encrypted) + 2) / 3) + 1];
	EVP_CIPHER_CTX *ctx = NULL;
	const EVP_CIPHER *cipher;
	size_t len;
	int n, final;
	int result = 1;

	/* stdin: one line containing the key, followed by the compact JSON payload. */
	cipher = read_key(key);
	if (!cipher) {
		result = 2;
		goto out;
	}

	len = fread(payload, 1, sizeof(payload), stdin);
	if (ferror(stdin) || len == 0 || len > MAX_PAYLOAD) {
		result = 3;
		goto out;
	}

	if (RAND_bytes(iv, IV_SIZE) != 1)
		goto out;
	/* Bark interprets the IV field as UTF-8 text. */
	for (size_t i = 0; i < IV_SIZE; i++)
		iv[i] = alphabet[iv[i] & 63];

	ctx = EVP_CIPHER_CTX_new();
	if (!ctx || !EVP_EncryptInit_ex(ctx, cipher, NULL, key, iv) ||
	    !EVP_EncryptUpdate(ctx, encrypted, &n, payload, (int)len) ||
	    !EVP_EncryptFinal_ex(ctx, encrypted + n, &final) ||
	    !EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_GCM_GET_TAG, TAG_SIZE, encrypted + n + final))
		goto out;

	EVP_EncodeBlock(base64, encrypted, n + final + TAG_SIZE);
	if (printf("{\"ciphertext\":\"%s\",\"iv\":\"%s\"}\n", base64, iv) >= 0 && fflush(stdout) == 0)
		result = 0;

out:
	OPENSSL_cleanse(key, sizeof(key));
	OPENSSL_cleanse(payload, sizeof(payload));
	EVP_CIPHER_CTX_free(ctx);
	return result;
}
