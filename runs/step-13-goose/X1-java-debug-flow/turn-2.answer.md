Evet, bu örnek tam olarak bulduğum hatayla örtüşüyor — ama kâğıt üzerinde değil, kodla da doğrulayayım. Küçük bir teşhis programını (yine proje dışında) çalıştırıyorum:

Tam doğrulandı. Teşhis dosyalarını temizliyorum:

## Evet — bulduğum neden bu örneği birebir açıklıyor

Rakamlarla karşılaştıralım (kod çalıştırarak doğruladım):

| | |
|---|---|
| Brüt tutar | 19,90 × 3 = **59,70 TL** |
| Beklenen (%15 indirim) | 59,70 × (1 − 15/100) = 50,745 → **50,75 TL** |
| Kodun ürettiği | **59,70 TL** ✗ |

`Kalem.tutar()` içindeki `indirimYuzde / 100` ifadesinde her iki taraf da `int` olduğu için tam sayı bölmesi yapılıyor: `15 / 100 = 0`. Böylece `(1 - 0) = 1` kalıyor ve indirim tamamen düşülmeden **brüt tutar aynen özeti geçiyor** — gördüğünüz 59,70 TL aslında indirimin hiç uygulanmadığı brüt satır tutarı. Teşhis çıktısından satır satır:

```
int bolmesi 15/100   = 0
Satir brut (indirimsiz) = 59.70 TL
Kodun satir tutari      = 59.70 TL
Toplam                  = 59.70 TL
```

### Örneğinizdeki diğer iki gözlem de uyuyor

- **"İndirimsiz siparişler doğru"** → Doğal, çünkü `0 / 100` de `0` olduğu için indirimsiz satırlarda bu hata hiçbir şeyi değiştirmiyor. Hata yalnızca %1–%99 arası indirimlerde etkili (bu yüzden müşteriler "bazen" diye tarif ediyor).
- **50,75 beklentisi** → Düzeltilmiş formülle (`15 / 100.0`) kodun ürettiği sonuç tam olarak **50,75 TL** çıkıyor; yani tek satırlık düzeltme sonrası müşterilerin beklediği rakamla birebir örtüşecek.

`toplam()` ve özet formatlamasında ayrı bir sorun yok; toplamın yanlış olması tamamen yanlış satır tutarlarının toplanmasından kaynaklanıyor. Projede hâlâ hiçbir şeyi değiştirmedim — düzeltmeyi (`indirimYuzde / 100.0`) ve buna eşlik edecek indirim testlerini eklememi isterseniz başlayabilirim.