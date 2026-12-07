## Rapor

### Bulunan hata (`src/unix/udp.c`, `uv__udp_sendmsgv`, satır ~1428–1450)

`uv_udp_try_send2` Linux'ta `sendmmsg`'i 20'lik batch'ler hâlinde çağırıyordu. Hazırlama döngüsü index'i `i++` ile batch başına 20 ilerletiyor, ardından `i += r` **tekrar** ilerletiyordu:

```c
for (n = 0; i < count && n < ARRAY_SIZE(m); i++, n++)   /* i'yi n kadar ilerletir */
  ...
nsent += r;
i += r;                                                  /* r == n olduğunda tekrar n ilerler */
```

- `sendmmsg` tam