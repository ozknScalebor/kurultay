Fix tamam. Şimdi müşteri örneğinin gerçek değerlerini doğrulamak için küçük bir probe çalıştırıyorum.

Probe sonucu: düzeltme sonrası satır tutarı 50,745 → özette 50,75 TL görünüyor, müşterinin beklediği değer. Şimdi testi ekliyorum.

Düzeltildi, tüm testler geçti.

**Düzeltme** — `src\siparis\Kalem.java:26`: `indirimYuzde / 100` → `indirimYuzde / 100.0` (tek karakterlik değişiklik; tamsayı bölmesini kayan noktaya çevirdim).

**Eklenen testler** (`test\siparis\SiparisTest.java`):
- Senin örneğin: Kitap 19,90 × 3, %15 → satır 50,745, toplam 50,75 TL (eski kodda 59,70 çıkardı, yani test bu hatayı yakalardı)
- %100 indirim → 0,00 TL
- İndirimli + indirimsiz karışık sipariş → 52,00 TL

**Test sonucu:** 7/7 geçti — `all tests passed`.

Özet artık müşterinin beklediği gibi: `Kitap x3  50.75 TL` / `Toplam 50.75 TL`. Derleme çıktısı (`out`) ve geçici probe dosyalarını temizledim.