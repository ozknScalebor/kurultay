# Rapor

## Bulunan sorun (kök neden)

Hata `src/unix/udp.c` içindeki `uv__udp_sendmsgv()` (src/unix/udp.c:1414) fonksiyonunun `sendmmsg` toplu gönderim döngüsündeydi:

```c
for (n = 0; i < count && n < ARRAY_SIZE(m); i++, n++)   /* hazırlama: i'yi n kadar ilerletir */
  ...
r = sendmmsg(fd, m, n, 0);                              /* r kadarını gönderir */
nsent += r;
i += r;                                                 /* i'yi İKİNCİ kez ilerletir! */
```

Hazırlama döngüsü `i`'yi zaten hazır