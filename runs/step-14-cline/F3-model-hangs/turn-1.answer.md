Projeyi önce inceleyeyim: hangi dosyalar var, mevcut kod yapısı ve test.js nasıl yazılmış görmem gerek.

Şimdi mevcut dosyaları okuyayım:

Mevcut yapıyı gördüm: `stats.js` içinde `sum`, `average`, `max` var, testler `node:assert/strict` ile düz `assert.equal` satırları halinde yazılmış.

**Planım:**
1. Önce mevcut `node test.js` çıktısına bakıp başlangıç durumunu doğrulayacağım (gözüme çarpan bir şey var: `average([])` şu an `0/0 = NaN` döndürür ama test `0` bekliyor — bunu doğrulayacağım).
2. `stats.js` içine `median` ekleyeceğim: girdi dizisini değiştirmeden kopya üzerinde sayısal sıralama, tek uzunlukta ortadaki eleman, çift uzunlukta ortadaki iki elemanın ortalaması. Boş dizide `max` ile tutarlı olarak `undefined` dönecek.
3. `test.js` içine aynı stilde testler ekleyeceğim (sıralanmamış girdi, tek/çift uzunluk, tek eleman, boş dizi, girdinin değişmediği).
4. `node test.js` ile doğrulayacağım.

Tahmin ettiğim gibi: test dosyası daha şimdiden kırık, çünkü `average([])` `NaN` dönüyor ama test `0` bekliyor. Test dosyası beklenen davranışı açıkça belgelediği için `average` içine boş dizi kontrolü ekleyip bunu da düzelteceğim; aksi halde `node test.js` hiç yeşil olmaz.

Şimdi `stats.js` içine `median` fonksiyonunu ve `test.js` içine testlerini ekliyorum:

Değişiklikler uygulandı. Şimdi testleri çalıştırıp dosyaların son halini doğruluyorum:

Tamamlandı, `node test.js` artık `ok` yazıp başarıyla çıkıyor.

**Yapılanlar:**

1. **`stats.js` — `median` fonksiyonu eklendi** (`module.exports` listesine de dahil edildi):
   - Girdi dizisini **değiştirmeden** kopya üzerinde sayısal sıralar (`[...xs].sort((a, b) => a - b)`).
   - Tek sayıda eleman varsa ortadaki elemanı, çift sayıda eleman varsa ortadaki iki elemanın ortalamasını döndürür (örn. `[4, 1, 3, 2]` → `2.5`).
   - Boş dizide, mevcut `max` fonksiyonuyla tutarlı olması için `undefined` döndürür (varsayımım bu yöndeydi; istersen `0` ya da hata fırlatacak şekilde değiştirebilirim).

2. **`test.js` — aynı mevcut stilde testler eklendi:** sıralanmamış girdi, çift uzunluk (2.5), tek eleman, negatif sayılar, boş dizi ve girdi dizisinin fonksiyon sonrası değişmediğini doğrulayan `deepEqual` kontrolü.

3. **Ek düzeltme (senden bağımsız, önceden var olan bir hata):** `node test.js` benim değişikliklerimden önce de kırmızıydı; `average([])` `NaN` dönüyordu ama test `0` bekliyordu. Testin belgelediği davranışa uyması için `average` içine boş dizi kontrolü (`if (!xs.length) return 0;`) ekledim. Bunu istemezsen geri alabilirim.