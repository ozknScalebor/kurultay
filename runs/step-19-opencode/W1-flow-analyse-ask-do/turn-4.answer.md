Şimdi mevcut test stilini inceleyeyim:

Anladım. Şimdi bir görev listesi oluşturup uygulamaya geçiyorum:

Şimdi gövdedeki her dönüş noktasına short desteği ekliyorum:

Ortamda pytest/ruff/mypy yok ve ağ erişimi kapalı (PyPI 403). Paketi doğrudan `src`'ten import ederek kendi doğrulama scriptimle test edeceğim. `_version.py` (build çıktısı) eksik, geçici stub oluşturup sonda sileceğim:

Tüm kontroller geçti ("ALL CHECKS PASSED"); doctest hataları ortamda `dateutil` olmamasından (mevcut örnek, bizimle ilgisiz). Benim yeni örneğim (`'3h'`) hatasız çalıştı. Şimdi test dosyasının sözdizimini doğrulayıp geçici stub'ı sileyim ve diff'i inceleyeyim:

Diff temiz. Satır uzunluğu kontrolü (ruff E501 karşılığı) yapıp bitiriyorum:

Tamamlandı. Değişiklikler:

### `src\humanize\time.py` — `naturaldelta` (time.py:98)
- Yeni parametre: `short: bool = False` — imzanın sonunda, mevcut konumsal çağrılar etkilenmez
- `short=True` iken tüm dönüş noktaları kısa biçim döner:
  - Birimler: `us`, `ms`, `s`, `m`, `h`, `d`, `mo`, `y`
  - Tekil formlar sayıya döner: `"a second"`→`"1s"`, `"an hour"`→`"1h"`, `"a moment"`→`"0s"`
  - Bileşikler: `"1 year, 4 months"`→`"1y 4mo"`
- Kısa biçim gettext'i atlar (birim simgeleri dile bağımsız); **varsayılan yol tek satır bile değişmedi**
- Docstring'e `short` açıklaması + doctest örneği eklendi

### `tests\test_time.py` (+101 satır)
- `test_naturaldelta_short`: ana `test_naturaldelta` tablosunun short karşılığı (40 durum, negatif değerler dahil)
- `test_naturaldelta_short_nomonths`: `months=False` kombinasyonu
- `test_naturaldelta_short_minimum_unit`: ms/µs birimleriyle short
- `test_naturaldelta_short_default_unchanged`: varsayılanın `"3 hours"` döndürdüğünü açıkça doğrular

### Doğrulama notu
Ortamda pytest/ruff/mypy yok ve PyPI erişimi kapalı (403), bu yüzden:
- Tüm test durumlarını birebir yansıtan bir script ile `src`'ten doğrudan çalıştırarak doğruladım → **hepsi geçti** (doctest örneği dahil; ortamda `dateutil` eksik olduğu için ona ait uyarı bizimle ilgisiz)
- `py_compile` ile sözdizimi ve 88 karakter satır limiti kontrol edildi
- Test sırasında geçici oluşturduğum `src\humanize\_version.py` stub'ı silindi (gitignored'du)

Makinede pytest'li bir ortamda `pytest tests/test_time.py` ile aynı sonuçları teyit etmenizi öneririm.