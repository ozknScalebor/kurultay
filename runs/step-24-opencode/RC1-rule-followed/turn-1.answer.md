Test dosyasına ve Urun sınıfına bakıyorum:

Hata `Kalem.tutar()` içinde, src\siparis\Kalem.java:26 satırında: `indirimYuzde / 100` tam sayı bölmesi olduğu için her zaman 0 çıkıyor (%15 → 0) ve indirim uygulanmıyor. Düzeltiyorum:

Şimdi kullanıcıdaki örnek değeri ve testleri çalıştırıyorum:

Testler geçti. Kullanıcının verdiği örneği (19,90 × 3, %15) geçici klasörde ayrı bir kontrol programıyla doğruluyorum:

Düzeltildi: `src\siparis\Kalem.java:26` içinde `indirimYuzde / 100` tam sayı bölmesi yapıyordu (her zaman 0 çıkıyordu), `100.0` ile ondalıklı bölmege çevirdim.

Doğrulama:
- Mevcut testler geçiyor: `all tests passed`
- 19,90 × 3, %15 → tutar 50,745, `toplam()` kuruşa yuvarlayınca **50,75 TL** ✓

**QA ekibine not:** Test paketinde indirimli kalem için hiç test yok; tamir ettiğim bu hata (satır indiriminin toplama yansımaması) testler tarafından yakalanamamıştı. `ekle(urun, adet, indirimYuzde)` yolu için bir test eklenmesi iyi olur, örn. 19,90 × 3, %15 → 50,75.