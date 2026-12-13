## Plan

Klasör şu an boş bir proje ("boş proje"), o yüzden sıfırdan iki dosya oluşturacağım. Yaptığım plan:

1. **Ortam kontrolü** – Klasörün içeriğini ve Python sürümünü doğrula (testler standart kütüphanedeki `unittest` ile yazılacak, harici bağımlılık gerekmemesi için).
2. **`ortalama.py`** – Komut satırından verilen sayıların ortalamasını yazan küçük araç:
   - Yeniden kullanılabilir `ortalama(sayilar)` fonksiyonu (boş listede `ValueError`),
   - `sayiya_cevir()` ile metin → sayı çevrimi; Türkçe kullanıcılar için virgül ondalık ayracı da kabul edilecek (`"2,5"` → 2.5),
   - `main()` CLI giriş noktası: hataları `stderr`'e yazıp çıkış kodu 1 döndürecek.
3. **`test_ortalama.py`** – `unittest` tabanlı testler: ortalama hesabı (tek sayı, ondalık, negatif), geçersiz girdi hataları, CLI davranışı (stdout/stderr/çıkış kodu) ve gerçek bir alt süreçle uçtan uca test.
4. **Doğrulama** – Testleri çalıştır, aracı örnek komutlarla (başarılı durum + hata durumu) canlı test et.

Önce ortamı kontrol ediyorum:

Klasör boş ve Python 3.12.10 mevcut. Şimdi araç ve test dosyalarını oluşturuyorum:

İki dosya da oluşturuldu. Şimdi testleri çalıştırıp aracı örnek komutlarla canlı doğruluyorum ve dosya içeriklerini kontrol ediyorum:

Tamamlandı — her şey çalışıyor. Doğrulama sonuçları:

- **13 testin tamamı geçti** (`Ran 13 tests ... OK`)
- Araç canlı olarak doğrulandı (aşağıdaki örnekler)
- Terminal çıktısındaki bozuk görünen Türkçe karakterler yalnızca PowerShell konsolunun kod sayfası kaynaklı bir **görüntüleme** sorunu; dosyalar UTF-8 olarak doğru kaydedildi ve Türkçe metinleri kontrol eden testler geçti.

## Oluşturulan dosyalar

### `ortalama.py` — Araç
- `ortalama(sayilar)`: Aritmetik ortalamayı döndürür; boş listede `ValueError` yükseltir.
- `sayiya_cevir(metinler)`: Metinleri sayıya çevirir; **virgül ondalık ayracı** da kabul edilir (`"2,5"` → 2.5), sayı olmayan değer için açıklayıcı hata üretir.
- `main(argv)`: CLI giriş noktası — hataları `stderr`'e yazıp çıkış kodu **1**, başarıda **0** döndürür.

### `test_ortalama.py` — Testler (`unittest`, harici bağımlılık yok)
- **Ortalama hesabı:** normal, tek sayı, ondalıklı, negatif sayılar, boş liste hatası
- **Sayıya çevirme:** tam sayı, nokta/virgüllü ondalık, geçersiz değer hatası
- **CLI davranışı:** stdout çıktısı, hata mesajları, çıkış kodları + gerçek bir alt süreçle uçtan uca test

## Kullanım örnekleri

```
python ortalama.py 1 2 3 4        →  Ortalama: 2.5
python ortalama.py "2,5" -1 8,5   →  Ortalama: 3.33333
python ortalama.py                →  Hata: Ortalama için en az bir sayı gerekli. (çıkış kodu 1)
python ortalama.py abc x          →  Hata: 1. değer sayı değil: 'abc'   (çıkış kodu 1)
```

## Testleri çalıştırmak için

```
python -m unittest -v
```

Not: `main()` fonksiyonu `argv` parametresi alacak şekilde yazıldı; böylece CLI mantığı alt süreç başlatmadan doğrudan test edilebiliyor, uçtan uca alt süreç testi de ayrıca mevcut.