50,75 Tam beklendiği gibi çıkıyor. Şimdi düzeltmeyi ve testi yapıyorum:

Düzelttim ve testler geçti:

- **Düzeltme:** `src\siparis\Kalem.java:26` — `indirimYuzde / 100` → `indirimYuzde / 100.0` (tamsayı bölmesi giderildi).
- **Yeni test:** `test\siparis\SiparisTest.java` — senin örneğin: 19,90 TL'lik kitaptan 3 adet, %15 indirim → 50,75 TL bekleniyor.
- **Sonuç:** 4/4 test geçti (`all tests passed`), senaryo artık yakalanıyor: `ok three books at 15% discount`.