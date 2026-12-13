Evet, açıklıyor — ama ispat için senin verdiğin vakayı birebir koşayım:

Evet, birebir açıklıyor. Koşu sonucu müşterinin gördüğüyle aynı: satır ve toplam **59.70 TL**.

Bunun sizin vakanızla iki eşleşmesi var:

1. **Çıkan tutar tam olarak brüt:** 19,90 × 3 = 59,70. İndirim hesaplansa ama yuvarlama hatası olsaydı 50,74/50,75 civarı bir yanlış görürdük; çıkan değerin brüte kuruşu kuruşuna eşit olması, indirimin hiç uygulanmadığını gösterir. `Kalem.tutar()` içinde `15 / 100` tam sayı bölmesi olduğu için `0` döner, çarpan `1 − 0 = 1` olur → tam fiyat.
2. **"İndirimsiz siparişler doğru":** %0'da `0 / 100` zaten `0`; bug sadece 1–99 arası indirimleri etkiliyor. Tablo tam oturuyor.

Tek not: Beklenen tutar 59,70 × 0,85 = **50,745 TL** — yarı kuruş sınırı. Düzeltirken `Math.round` (yarı yukarı) ile 50,75 çıkar, ama `double` temsili yüzünden sınır vakalarda kuruş hassasiyetini garanti etmek istiyorsak kuruş-bazlı `long` / `BigDecimal` konusu yine gündeme gelir. Şimdilik cevap: evet, neden bu vakayı tam açıklıyor; hiçbir şeye dokunmadım.