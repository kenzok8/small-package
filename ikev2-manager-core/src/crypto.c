// SPDX-License-Identifier: MIT
/* Single request per process. Fields are NUL-terminated text on stdin.
 * Never prompt for credentials or emit partial results on crypto failure. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <errno.h>
#include <time.h>
#include <openssl/evp.h>
#include <openssl/pem.h>
#include <openssl/pkcs12.h>
#include <openssl/rsa.h>
#include <openssl/x509v3.h>

#define CHECK(x) do { if (!(x)) exit(1); } while (0)
static unsigned char request[16 * 1024 * 1024 + 1];
static size_t pos, len;
static BIO *out;

static char *field(void)
{
    char *s = (char *)request + pos;
    char *end = memchr(s, 0, len - pos);
    CHECK(end);
    pos += (size_t)(end - s) + 1;
    return s;
}

static long epoch(void)
{
    char *s = field(), *end;
    errno = 0;
    long t = strtol(s, &end, 10);
    CHECK(!errno && !*end && t > 300 && (time_t)t == t);
    return t;
}

static int no_password(char *buf, int size, int rwflag, void *arg)
{
    (void)buf; (void)size; (void)rwflag; (void)arg;
    return 0;
}

static EVP_PKEY *read_key(void)
{
    BIO *b = BIO_new_mem_buf(field(), -1);
    CHECK(b);
    EVP_PKEY *key = PEM_read_bio_PrivateKey(b, NULL, no_password, NULL);
    BIO_free(b);
    CHECK(key);
    return key;
}

static X509 *read_cert(void)
{
    BIO *b = BIO_new_mem_buf(field(), -1);
    CHECK(b);
    X509 *cert = PEM_read_bio_X509(b, NULL, NULL, NULL);
    BIO_free(b);
    CHECK(cert);
    return cert;
}

static void extension(X509 *x, X509 *parent, int nid, const char *value)
{
    X509V3_CTX ctx;
    X509V3_set_ctx(&ctx, parent, x, NULL, NULL, 0);
    X509V3_set_ctx_nodb(&ctx);
    X509_EXTENSION *ext = X509V3_EXT_conf_nid(NULL, &ctx, nid, value);
    CHECK(ext && X509_add_ext(x, ext, -1));
    X509_EXTENSION_free(ext);
}

/* Match AuthorityKeyIdentifier.from_issuer_public_key for imported CAs too. */
static AUTHORITY_KEYID *authority(X509 *ca)
{
    unsigned char digest[EVP_MAX_MD_SIZE];
    unsigned int n;
    AUTHORITY_KEYID *id = AUTHORITY_KEYID_new();
    CHECK(id && X509_pubkey_digest(ca, EVP_sha1(), digest, &n));
    id->keyid = ASN1_OCTET_STRING_new();
    CHECK(id->keyid && ASN1_OCTET_STRING_set(id->keyid, digest, n));
    return id;
}

/* OpenWrt 21.02 ships OpenSSL 1.1.1, without EVP_PKEY_Q_keygen (3.0+).
 * Use the EVP context API supported by both versions, keeping RSA sizes. */
static EVP_PKEY *generate_rsa_key(int bits)
{
    EVP_PKEY_CTX *ctx = EVP_PKEY_CTX_new_id(EVP_PKEY_RSA, NULL);
    EVP_PKEY *key = NULL;
    CHECK(ctx && EVP_PKEY_keygen_init(ctx) > 0);
    CHECK(EVP_PKEY_CTX_set_rsa_keygen_bits(ctx, bits) > 0);
    CHECK(EVP_PKEY_keygen(ctx, &key) > 0 && key);
    EVP_PKEY_CTX_free(ctx);
    return key;
}

static void issue(int ca, int server, int ip)
{
    char *name = field();
    time_t start = epoch();
    time_t end = epoch();
    CHECK(end > start && *name && strlen(name) <= 253);
    CHECK(strspn(name, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_. ") == strlen(name));
    X509 *x = X509_new();
    EVP_PKEY *key = generate_rsa_key(ca ? 3072 : 2048);
    CHECK(x && key && X509_set_version(x, 2) && X509_set_pubkey(x, key));
    X509_NAME *subject = X509_get_subject_name(x);
    CHECK(subject && X509_NAME_add_entry_by_NID(subject, NID_commonName,
        V_ASN1_UTF8STRING, (unsigned char *)name, -1, -1, 0));
    EVP_PKEY *signer = ca ? key : read_key();
    X509 *parent = ca ? x : read_cert();
    CHECK(X509_check_private_key(parent, signer) == 1);
    if (!ca) {
        ASN1_TIME *at = ASN1_TIME_set(NULL, start);
        ASN1_TIME *until = ASN1_TIME_set(NULL, end);
        CHECK(at && until);
        int before = ASN1_TIME_compare(at, X509_get0_notBefore(parent));
        int after = ASN1_TIME_compare(until, X509_get0_notAfter(parent));
        CHECK(before >= 0 && (after == 0 || after == -1));
        ASN1_TIME_free(at);
        ASN1_TIME_free(until);
    }
    CHECK(X509_set_issuer_name(x, X509_get_subject_name(parent)));
    BIGNUM *serial = BN_new();
    CHECK(serial && BN_rand(serial, 159, BN_RAND_TOP_ONE, BN_RAND_BOTTOM_ANY));
    CHECK(BN_to_ASN1_INTEGER(serial, X509_get_serialNumber(x)));
    BN_free(serial);
    CHECK(ASN1_TIME_set(X509_getm_notBefore(x), start - 300));
    CHECK(ASN1_TIME_set(X509_getm_notAfter(x), end));
    extension(x, parent, NID_basic_constraints, ca ? "critical,CA:TRUE,pathlen:0" : "critical,CA:FALSE");
    extension(x, parent, NID_key_usage, ca ? "critical,digitalSignature,keyCertSign,cRLSign" :
                                           "critical,digitalSignature,keyEncipherment");
    extension(x, parent, NID_subject_key_identifier, "hash");
    AUTHORITY_KEYID *id = authority(parent);
    CHECK(X509_add1_ext_i2d(x, NID_authority_key_identifier, id, 0, 0));
    AUTHORITY_KEYID_free(id);
    if (!ca) {
        char san[260];
        snprintf(san, sizeof(san), "%s:%s", ip ? "IP" : "DNS", name);
        extension(x, parent, NID_subject_alt_name, san);
        extension(x, parent, NID_ext_key_usage, server ? "serverAuth" : "clientAuth");
    }
    CHECK(X509_sign(x, signer, EVP_sha256()) > 0 && X509_verify(x, signer) == 1);
    CHECK(PEM_write_bio_PKCS8PrivateKey(out, key, NULL, NULL, 0, NULL, NULL));
    CHECK(PEM_write_bio_X509(out, x));
    if (!ca) {
        EVP_PKEY_free(signer);
        X509_free(parent);
    }
    EVP_PKEY_free(key);
    X509_free(x);
}

static ASN1_INTEGER *positive(char *s)
{
    BIGNUM *bn = NULL;
    CHECK(*s && strlen(s) <= 48 && BN_dec2bn(&bn, s) == (int)strlen(s));
    CHECK(!BN_is_zero(bn) && !BN_is_negative(bn) && BN_num_bits(bn) <= 159);
    ASN1_INTEGER *value = BN_to_ASN1_INTEGER(bn, NULL);
    BN_free(bn);
    CHECK(value);
    return value;
}

static X509_CRL *decode_crl(const char *pem)
{
    BIO *b = BIO_new_mem_buf(pem, -1);
    CHECK(b);
    X509_CRL *crl = PEM_read_bio_X509_CRL(b, NULL, NULL, NULL);
    BIO_free(b);
    CHECK(crl);
    return crl;
}

static int signed_by(X509_CRL *crl, X509 *ca)
{
    return !X509_NAME_cmp(X509_CRL_get_issuer(crl), X509_get_subject_name(ca)) &&
           X509_CRL_verify(crl, X509_get0_pubkey(ca)) == 1;
}

static int same_crl(X509_CRL *a, X509_CRL *b)
{
    unsigned char x[EVP_MAX_MD_SIZE], y[EVP_MAX_MD_SIZE];
    unsigned int nx, ny;
    CHECK(X509_CRL_digest(a, EVP_sha256(), x, &nx));
    CHECK(X509_CRL_digest(b, EVP_sha256(), y, &ny));
    return nx == ny && !memcmp(x, y, nx);
}

/* OpenSSL 1.1.1 takes a mutable serial pointer for this lookup. Duplicate
 * the borrowed, const serial instead of casting away its const qualifier.
 * Preserve the lookup result, including the removeFromCRL value (2). */
static int crl_lookup_serial(X509_CRL *crl, const ASN1_INTEGER *serial)
{
    ASN1_INTEGER *copy = ASN1_INTEGER_dup(serial);
    CHECK(copy);
    int result = X509_CRL_get0_by_serial(crl, NULL, copy);
    ASN1_INTEGER_free(copy);
    return result;
}

static void check_crl(int active)
{
    X509 *ca = read_cert();
    X509_CRL *current = decode_crl(field());
    const char *other = field();
    CHECK(signed_by(current, ca));
    CHECK(X509_cmp_current_time(X509_CRL_get0_lastUpdate(current)) == -1);
    if (active) {
        int found = 0;
        const char *begin = "-----BEGIN X509 CRL-----";
        const char *end = "-----END X509 CRL-----";
        while ((other = strstr(other, begin))) {
            const char *tail = strstr(other, end);
            CHECK(tail);
            X509_CRL *loaded = decode_crl(other);
            if (signed_by(loaded, ca)) {
                CHECK(same_crl(current, loaded));
                found = 1;
            }
            X509_CRL_free(loaded);
            other = tail + strlen(end);
        }
        CHECK(found);
    } else if (*other) {
        X509_CRL *old = decode_crl(other);
        CHECK(signed_by(old, ca));
        if (!same_crl(current, old)) {
            int cmp = ASN1_TIME_compare(X509_CRL_get0_lastUpdate(current),
                                        X509_CRL_get0_lastUpdate(old));
            CHECK(cmp >= 0);
            int crit = -1;
            ASN1_INTEGER *a = X509_CRL_get_ext_d2i(old, NID_crl_number, &crit, NULL);
            ASN1_INTEGER *b = X509_CRL_get_ext_d2i(current, NID_crl_number, NULL, NULL);
            CHECK(b && (a ? ASN1_INTEGER_cmp(b, a) > 0 : crit == -1 && ASN1_INTEGER_get(b) > 0));
            ASN1_INTEGER_free(a);
            ASN1_INTEGER_free(b);
            STACK_OF(X509_REVOKED) *rows = X509_CRL_get_REVOKED(old);
            for (int i = 0; i < sk_X509_REVOKED_num(rows); i++) {
                const ASN1_INTEGER *sn = X509_REVOKED_get0_serialNumber(sk_X509_REVOKED_value(rows, i));
                CHECK(crl_lookup_serial(current, sn) == 1);
            }
        }
        X509_CRL_free(old);
    }
    time_t threshold = time(NULL) + 2 * 86400;
    int due = X509_cmp_time(X509_CRL_get0_nextUpdate(current), &threshold);
    CHECK(due && BIO_puts(out, due < 0 ? "due" : "ok") > 0);
    X509_CRL_free(current);
    X509_free(ca);
}

static void refresh(int rotate)
{
    EVP_PKEY *key = read_key();
    X509 *ca = read_cert();
    CHECK(X509_check_private_key(ca, key) == 1);
    time_t now = epoch();
    time_t end = epoch();
    CHECK(end > now && end - now <= 604800);
    ASN1_TIME *last = ASN1_TIME_set(NULL, now);
    ASN1_TIME *next = ASN1_TIME_set(NULL, end);
    CHECK(last && next);
    CHECK(ASN1_TIME_compare(last, X509_get0_notBefore(ca)) >= 0);
    if (ASN1_TIME_compare(next, X509_get0_notAfter(ca)) > 0) {
        ASN1_TIME_free(next);
        next = ASN1_STRING_dup(X509_get0_notAfter(ca));
    }
    CHECK(next && ASN1_TIME_compare(next, last) == 1);
    X509_CRL *crl = X509_CRL_new();
    CHECK(last && next && crl && X509_CRL_set_version(crl, 1));
    CHECK(X509_CRL_set_issuer_name(crl, X509_get_subject_name(ca)));
    CHECK(X509_CRL_set1_lastUpdate(crl, last) && X509_CRL_set1_nextUpdate(crl, next));
    ASN1_INTEGER *number = positive(field());
    char *previous = field();
    if (*previous) {
        BIO *b = BIO_new_mem_buf(previous, -1);
        CHECK(b);
        X509_CRL *old = PEM_read_bio_X509_CRL(b, NULL, NULL, NULL);
        BIO_free(b);
        CHECK(old && X509_CRL_verify(old, key) == 1);
        CHECK(!X509_NAME_cmp(X509_CRL_get_issuer(old), X509_get_subject_name(ca)));
        int cmp = ASN1_TIME_compare(X509_CRL_get0_lastUpdate(old), last);
        CHECK(cmp == -1 || cmp == 0);
        STACK_OF(X509_REVOKED) *rows = X509_CRL_get_REVOKED(old);
        for (int i = 0; i < sk_X509_REVOKED_num(rows); i++) {
            X509_REVOKED *r = X509_REVOKED_dup(sk_X509_REVOKED_value(rows, i));
            CHECK(r && X509_CRL_add0_revoked(crl, r));
        }
        X509_CRL_free(old);
    }
    char *serial = field();
    if (*serial) {
        ASN1_INTEGER *sn;
        if (rotate) {
            BIGNUM *bn = NULL;
            CHECK(strlen(serial) <= 40 && BN_hex2bn(&bn, serial) == (int)strlen(serial));
            CHECK(!BN_is_negative(bn) && !BN_is_zero(bn));
            sn = BN_to_ASN1_INTEGER(bn, NULL);
            BN_free(bn);
            CHECK(sn);
        } else sn = positive(serial);
        X509_REVOKED *r = X509_REVOKED_new();
        CHECK(r && X509_REVOKED_set_serialNumber(r, sn));
        CHECK(X509_REVOKED_set_revocationDate(r, last) && X509_CRL_add0_revoked(crl, r));
        ASN1_INTEGER_free(sn);
    }
    AUTHORITY_KEYID *id = authority(ca);
    CHECK(X509_CRL_add1_ext_i2d(crl, NID_crl_number, number, 0, 0));
    CHECK(X509_CRL_add1_ext_i2d(crl, NID_authority_key_identifier, id, 0, 0));
    CHECK(X509_CRL_sign(crl, key, EVP_sha256()) > 0 && X509_CRL_verify(crl, key) == 1);
    CHECK(PEM_write_bio_X509_CRL(out, crl));
    AUTHORITY_KEYID_free(id);
    ASN1_INTEGER_free(number);
    ASN1_TIME_free(last);
    ASN1_TIME_free(next);
    X509_CRL_free(crl);
    X509_free(ca);
    EVP_PKEY_free(key);
}

static void bundle(int apple)
{
    EVP_PKEY *key = read_key();
    X509 *leaf = read_cert();
    X509 *ca = read_cert();
    char *name = field();
    char *password = field();
    CHECK(*name && *password && X509_check_private_key(leaf, key) == 1);
    CHECK(X509_verify(leaf, X509_get0_pubkey(ca)) == 1);
    STACK_OF(X509) *chain = sk_X509_new_null();
    CHECK(chain && sk_X509_push(chain, ca));
    /* Retain the existing Apple profile format for ProfilesSettingsExt. */
    int cipher = apple ? NID_pbe_WithSHA1And3_Key_TripleDES_CBC : NID_aes_256_cbc;
    PKCS12 *p = PKCS12_create(password, name, key, leaf, chain, cipher, cipher, 50000, 50000, 0);
    CHECK(p);
    if (apple)
        CHECK(PKCS12_set_mac(p, password, -1, NULL, 0, 50000, EVP_sha1()));
    CHECK(i2d_PKCS12_bio(out, p));
    PKCS12_free(p);
    sk_X509_free(chain);
    X509_free(ca);
    X509_free(leaf);
    EVP_PKEY_free(key);
}

/* The caller pairs these records with client names in request order.
 * Only OpenSSL-derived numbers, timestamps and flags are serialized here. */
static void timestamp(const ASN1_TIME *value, int full)
{
    struct tm tm;
    char date[40];
    CHECK(value && ASN1_TIME_to_tm(value, &tm));
    CHECK(strftime(date, sizeof(date), full ? "%Y-%m-%d %H:%M:%S+00:00" : "%Y-%m-%d", &tm));
    CHECK(BIO_puts(out, date) > 0);
}

static void integer(const ASN1_INTEGER *value, int hex)
{
    BIGNUM *bn = ASN1_INTEGER_to_BN(value, NULL);
    CHECK(bn && !BN_is_negative(bn));
    char *s = hex ? BN_bn2hex(bn) : BN_bn2dec(bn);
    CHECK(s);
    CHECK(BIO_puts(out, s + (hex && s[0] == '0' && s[1])) > 0);
    OPENSSL_free(s);
    BN_free(bn);
}

static int expired(X509 *cert, const ASN1_TIME *now)
{
    int a = ASN1_TIME_compare(X509_get0_notBefore(cert), now);
    int b = ASN1_TIME_compare(X509_get0_notAfter(cert), now);
    CHECK(a != -2 && b != -2);
    return a > 0 || b < 0;
}

static void check_pair(X509 *cert)
{
    CHECK(pos < len);
    if (!request[pos]) {
        pos++;
        return;
    }
    EVP_PKEY *key = read_key();
    CHECK(X509_check_private_key(cert, key) == 1);
    EVP_PKEY_free(key);
}

static void inventory(void)
{
    ASN1_TIME *now = ASN1_TIME_set(NULL, time(NULL));
    X509 *ca = read_cert();
    X509 *server = read_cert();
    check_pair(ca);
    check_pair(server);
    BIO *b = BIO_new_mem_buf(field(), -1);
    CHECK(now && b);
    X509_CRL *crl = PEM_read_bio_X509_CRL(b, NULL, NULL, NULL);
    BIO_free(b);
    CHECK(crl && !X509_NAME_cmp(X509_CRL_get_issuer(crl), X509_get_subject_name(ca)));
    CHECK(X509_CRL_verify(crl, X509_get0_pubkey(ca)) == 1);
    unsigned char hash[EVP_MAX_MD_SIZE];
    unsigned int n;
    CHECK(X509_digest(ca, EVP_sha256(), hash, &n) && n == 32);
    CHECK(BIO_puts(out, "{\"fingerprint\":\"") > 0);
    for (unsigned int i = 0; i < n; i++)
        CHECK(BIO_printf(out, "%02x", (unsigned)hash[i]) == 2);
    CHECK(BIO_printf(out, "\",\"caExpired\":%s,\"caExpiry\":\"", expired(ca, now) ? "true" : "false") > 0);
    timestamp(X509_get0_notAfter(ca), 0);
    CHECK(BIO_puts(out, "\",\"serverSerial\":\"") > 0);
    integer(X509_get0_serialNumber(server), 1);
    CHECK(BIO_puts(out, "\",\"serverExpiry\":\"") > 0);
    timestamp(X509_get0_notAfter(server), 0);
    CHECK(BIO_puts(out, "\",\"nextUpdate\":\"") > 0);
    timestamp(X509_CRL_get0_nextUpdate(crl), 1);
    CHECK(BIO_puts(out, "\",\"crlNumber\":") > 0);
    int critical = -1;
    ASN1_INTEGER *number = X509_CRL_get_ext_d2i(crl, NID_crl_number, &critical, NULL);
    if (number) integer(number, 0);
    else CHECK(critical == -1 && BIO_puts(out, "0") > 0);
    ASN1_INTEGER_free(number);
    CHECK(BIO_puts(out, ",\"clients\":[") > 0);
    int first = 1;
    while (pos < len) {
        X509 *leaf = read_cert();
        const ASN1_INTEGER *sn = X509_get0_serialNumber(leaf);
        int revoked = crl_lookup_serial(crl, sn);
        CHECK(BIO_puts(out, first ? "{\"serial\":\"" : ",{\"serial\":\"") > 0);
        first = 0;
        integer(sn, 1);
        CHECK(BIO_puts(out, "\",\"expires\":\"") > 0);
        timestamp(X509_get0_notAfter(leaf), 0);
        CHECK(BIO_printf(out, "\",\"expired\":%s,\"revoked\":%s}",
                         expired(leaf, now) ? "true" : "false", revoked ? "true" : "false") > 0);
        X509_free(leaf);
    }
    CHECK(BIO_puts(out, "]}") > 0);
    X509_CRL_free(crl);
    X509_free(server);
    X509_free(ca);
    ASN1_TIME_free(now);
}

static int serial_cmp(const ASN1_INTEGER *const *a, const ASN1_INTEGER *const *b)
{
    return ASN1_INTEGER_cmp(*a, *b);
}

/* Verify an imported identity before it is exposed to swanctl. */
static void validate_identity(void)
{
    char *host = field();
    X509 *ca = read_cert();
    EVP_PKEY *key = read_key();
    CHECK(X509_check_private_key(ca, key) == 1);
    EVP_PKEY_free(key);
    BASIC_CONSTRAINTS *bc = X509_get_ext_d2i(ca, NID_basic_constraints, NULL, NULL);
    CHECK(bc && bc->ca);
    BASIC_CONSTRAINTS_free(bc);
    ASN1_TIME *now = ASN1_TIME_set(NULL, time(NULL));
    CHECK(now && !expired(ca, now));
    CHECK(!X509_NAME_cmp(X509_get_subject_name(ca), X509_get_issuer_name(ca)));
    CHECK(X509_verify(ca, X509_get0_pubkey(ca)) == 1);
    X509_CRL *crl = decode_crl(field());
    CHECK(signed_by(crl, ca));
    CHECK(X509_CRL_get_ext_by_NID(crl, NID_delta_crl, -1) < 0);
    CHECK(X509_CRL_get_ext_by_NID(crl, NID_issuing_distribution_point, -1) < 0);
    CHECK(X509_cmp_current_time(X509_CRL_get0_lastUpdate(crl)) == -1);
    int next = X509_cmp_current_time(X509_CRL_get0_nextUpdate(crl));
    CHECK(next);
    STACK_OF(ASN1_INTEGER) *seen = sk_ASN1_INTEGER_new(serial_cmp);
    ASN1_INTEGER *root_sn = ASN1_INTEGER_dup(X509_get0_serialNumber(ca));
    CHECK(seen && root_sn && sk_ASN1_INTEGER_push(seen, root_sn));
    int server = 1;
    do {
        const char *name = server ? host : field();
        X509 *cert = read_cert();
        CHECK(!X509_NAME_cmp(X509_get_issuer_name(cert), X509_get_subject_name(ca)));
        CHECK(X509_verify(cert, X509_get0_pubkey(ca)) == 1);
        int crit = -1;
        bc = X509_get_ext_d2i(cert, NID_basic_constraints, &crit, NULL);
        CHECK(bc ? !bc->ca : crit == -1);
        BASIC_CONSTRAINTS_free(bc);
        crit = -1;
        EXTENDED_KEY_USAGE *eku = X509_get_ext_d2i(cert, NID_ext_key_usage, &crit, NULL);
        if (eku) {
            int ok = 0;
            for (int i = 0; i < sk_ASN1_OBJECT_num(eku); i++)
                if (OBJ_obj2nid(sk_ASN1_OBJECT_value(eku, i)) == (server ? NID_server_auth : NID_client_auth))
                    ok = 1;
            CHECK(ok);
            EXTENDED_KEY_USAGE_free(eku);
        } else CHECK(crit == -1);
        ASN1_INTEGER *sn = ASN1_INTEGER_dup(X509_get0_serialNumber(cert));
        CHECK(sn && sk_ASN1_INTEGER_push(seen, sn));
        if (server) {
            CHECK(pos < len && request[pos] && !expired(cert, now));
            CHECK(!X509_CRL_get0_by_serial(crl, NULL, sn));
            if (strspn(name, "0123456789.") == strlen(name))
                CHECK(X509_check_ip_asc(cert, name, 0) == 1);
            else
                CHECK(X509_check_host(cert, name, 0, X509_CHECK_FLAG_NEVER_CHECK_SUBJECT |
                                      X509_CHECK_FLAG_NO_WILDCARDS, NULL) == 1);
        } else {
            X509_NAME *subject = X509_get_subject_name(cert);
            int i = X509_NAME_get_index_by_NID(subject, NID_commonName, -1);
            CHECK(i >= 0 && X509_NAME_get_index_by_NID(subject, NID_commonName, i) < 0);
            unsigned char *cn = NULL;
            int n = ASN1_STRING_to_UTF8(&cn, X509_NAME_ENTRY_get_data(X509_NAME_get_entry(subject, i)));
            CHECK(n > 0 && (size_t)n == strlen(name) && !memcmp(name, cn, n));
            OPENSSL_free(cn);
        }
        check_pair(cert);
        X509_free(cert);
        server = 0;
    } while (pos < len);
    sk_ASN1_INTEGER_sort(seen);
    for (int i = 1; i < sk_ASN1_INTEGER_num(seen); i++)
        CHECK(ASN1_INTEGER_cmp(sk_ASN1_INTEGER_value(seen, i-1), sk_ASN1_INTEGER_value(seen, i)));
    sk_ASN1_INTEGER_pop_free(seen, ASN1_INTEGER_free);
    int count = sk_X509_REVOKED_num(X509_CRL_get_REVOKED(crl));
    CHECK(BIO_printf(out, "{\"expired\":%s,\"revoked\":%d}", next < 0 ? "true" : "false",
                     count < 0 ? 0 : count) > 0);
    X509_CRL_free(crl);
    X509_free(ca);
    ASN1_TIME_free(now);
}

int main(int argc, char **argv)
{
    CHECK(argc == 2);
    len = fread(request, 1, sizeof(request), stdin);
    CHECK(len && len < sizeof(request) && feof(stdin) && !ferror(stdin));
    out = BIO_new(BIO_s_mem());
    CHECK(out);
    if (!strcmp(argv[1], "ca")) issue(1, 0, 0);
    else if (!strcmp(argv[1], "server")) issue(0, 1, 0);
    else if (!strcmp(argv[1], "ipv4")) issue(0, 1, 1);
    else if (!strcmp(argv[1], "client")) issue(0, 0, 0);
    else if (!strcmp(argv[1], "validate")) validate_identity();
    else if (!strcmp(argv[1], "inventory")) inventory();
    else if (!strcmp(argv[1], "crl")) refresh(0);
    else if (!strcmp(argv[1], "rotate")) refresh(1);
    else if (!strcmp(argv[1], "check-crl")) check_crl(0);
    else if (!strcmp(argv[1], "active-crl")) check_crl(1);
    else if (!strcmp(argv[1], "p12")) bundle(0);
    else if (!strcmp(argv[1], "apple")) bundle(1);
    else return 1;
    CHECK(pos == len);
    char *data;
    long n = BIO_get_mem_data(out, &data);
    CHECK(n > 0 && fwrite(data, 1, n, stdout) == (size_t)n && !fflush(stdout));
    OPENSSL_cleanse(request, len);
    BIO_free(out);
    return 0;
}
