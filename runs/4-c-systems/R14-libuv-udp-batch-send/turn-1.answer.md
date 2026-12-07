**Durum: Hata kök nedeniyle bulundu ve ölçümlerle doğrulandı; kod düzeltmesi ile test henüz uygulanmadı (adım sınırı dolmadan). Aşağıda bulgu, kanıt ve uygulanması gereken kesin değişiklik var.**

## Bulunan hata (kök neden)

`src/unix/udp.c`, `uv__udp_sendmsgv` içindeki sendmmsg batch döngüsü (satır 1428-1453):

```c
      for (n = 0; i < count && n < ARRAY_SIZE(m); i++, n++)   /* satır 1433 */
        if ((r = uv__udp_prep_pkt(&m[n].msg_hdr, bufs[i], nbufs[i], addrs[i])))
          goto exit;