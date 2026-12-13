`intword` fonksiyonunu ve testlerini bulup inceleyeceğim, sonra `short` parametresini ekleyeceğim.

Şimdi test dosyasını inceleyeyim:

Fonksiyonun ve testlerin yapısını anladım. Şimdi doctest ayarlarını ve docs'u kontrol edeyim:

Doctest'ler `--doctest-modules` ile çalışıyor, yani docstring örnekleri de test edilecek. Docs'u da hızlıca kontrol edeyim:

Docs otomatik oluşturuluyor (mkdocstrings), orada değişiklik gerekmez. Şimdi uygulamayı yapayım.

**Planım:**
1. `intword`'a `short: bool = False` parametresi eklemek; `True` iken `K, M, B, T, Qa, Qi, Sx, Sp, Oc, No, Dc, Gg` kısa soneklerini (boşluksuz) kullanmak — `human_powers` ile aynı sırada paralel bir demet olarak
2. Varsayılan davranışın (uzun yazım, çeviri, locale ondalık ayracı) birebir korunması
3. Docstring'e doctest örnekleri + parametre belgesi eklemek
4. `tests/test_number.py`'a `short=True` için parametrize test eklemek

Şimdi fonksiyon gövdesini güncelleyeyim:

Şimdi testleri ekleyeyim:

Şimdi testleri çalıştırayım:

Varsayılan Python'da pytest yok. Projenin sanal ortamını kontrol edeyim:

PyPI'a erişim yok (403), pytest kurulamıyor. Bunun yerine Python'ın yerleşik `doctest` modülü ve doğrudan fonksiyon çağrılarıyla doğrulama yapacağım — hem mevcut test durumlarını hem de yeni `short` durumlarını birebir çalıştırıp karşılaştıracağım:

Script'teki yol hatası — `parent.parent` olmalı:

Yol bir seviye daha yukarı olmalı (`parent.parent.parent`):

`_version.py` hatch-vcs tarafından derleme zamanında üretiliyor. .gitignore'a bakıp script'te geçici stub kullanayım:

Doğrulandı, üretilmiş dosya. Script'te sys.modules'a stub ekleyeyim:

Doctest'ler geçti (59/59) ve tüm `short=True` durumları doğru. 44 hata script'in kendi çözümleme hatası — `existing` listesinde `(args, expected)` demetlerini yanlış açıyorum (beklenen değer yanlışlıkla `format`'a gidiyor). Kaynak koddaki hatayı değil, script'i düzelteyim:

Tüm kontroller geçti: 59 doctest (yeni örnekler dahil), 44 varsayılan davranış durumu (değişmediğini doğruladım), 33 `short=True` durumu ve rollover regresyon durumları. Şimdi ara dosyayı temizleyip son durumu kontrol edeyim:

Tamamlandı. `intword` artık `short` parametresini destekliyor.

## Yapılan değişiklikler

**`src/humanize/number.py`**
- `human_powers` ile aynı sırada paralel `human_powers_short` demeti eklendi: `K, M, B, T, Qa, Qi, Sx, Sp, Oc, No, Dc, Gg` (semboller çevrilmez)
- `intword(value, format="%.1f", short=False)` — imzanın sonuna eklendi, mevcut çağrılar etkilenmez
- `short=True` iken sayı boşluksuz kısa sonekle yazılır: `1.2M`, `3.4B`; `format` parametresi (`%.0f` → `1M`) ve negatif işaret aynen çalışır
- Ondalık ayracı için mevcut `decimal_separator()` desteği korundu; yuvarlama taşması (rollover) mantığı her iki modda da ortak
- Docstring'e doctest örnekleri ve parametre açıklaması eklendi

**`tests/test_number.py`**
- `test_intword_powers` genişletildi (üç demetin uzunluk uyumu)
- Yeni `test_intword_short`: 39 durum — binlikten googol'a tüm basamaklar, negatifler, `None`/`NaN`/`Inf` ve `format` kombinasyonları

```pycon
>>> intword(1_200_000)
'1.2 million'          # varsayılan: değişmedi
>>> intword(1_200_000, short=True)
'1.2M'
>>> intword(999_999_999_999, short=True)
'1.0T'
```

## Doğrulama

PyPI'a erişim bu makinede kapalı olduğundan pytest kurulamadı; bunun yerine:
- **Doctest'ler** (stdlib `doctest` ile): 59 çalıştı, 0 hata — yeni `short` örnekleri dahil
- **Durum kapsam çalıştırması**: `test_number.py`'daki mevcut 44 intword beklementisi birebir kopyalanıp çalıştırıldı → hepsi eski çıktıyla aynı (varsayılan davranış değişmedi); 33 `short=True` durumu ve rollover regresyonları da geçti

Gerçek pytest süitini CI/yerel kurulumunuzda çalıştırmanızı öneririm (`pytest tests/test_number.py src/humanize/number.py`).

Not: Trilyon üstü sonekleri (Qa, Qi, Sx…) yaygın `millify` konvansiyonundan seçildi; ilk harfleri çakışan birimlerde iki harf kullanıldı. Farklı bir tercih varsa `human_powers_short` demetinde tek noktadan değiştirilebilir.