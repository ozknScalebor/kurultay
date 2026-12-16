Button sınıfını inceleyip köşe yarıçapı metotlarını ekleyeceğim. Önce ilgili dosyaları okuyayım.

Theme sınıfındaki `mButtonCornerRadius` tanımına ve benzer override desenlerine bakayım.

Widget'taki `mFontSize` deseni: `-1` değeri "temayı kullan" anlamına geliyor. Aynı deseni izleyeceğim. Python bağlamalarını da kontrol edeyim.

Yapı netleşti. `Widget::mFontSize`'taki deseni aynen uygulayacağım: `mCornerRadius = -1` "temadaki `mButtonCornerRadius`'ı kullan" anlamına gelecek. Önce başlık dosyasına metotları ve üye değişkeni ekliyorum.

Şimdi `button.cpp`'de kurucuya başlangıç değeri ekleyip çizimde kullanıyorum.

Değişiklikleri doğrulayayım.

Derleme doğrulaması için neyin gerekli olduğuna hızlıca bakayım.

Değişiklik tamamlandı. Yapılanlar:

## Değişiklikler

**`include\nanogui\button.h`**
- `cornerRadius()` ve `setCornerRadius(int)` metotları eklendi (satır 75–79), mevcut accessor stilinde.
- `int mCornerRadius` üyesi eklendi (satır 170–171).

**`src\button.cpp`**
- Kurucuda `mCornerRadius(-1)` başlangıç değeri (satır 23).
- `draw()` içinde etkin yarıçap hesaplanıp üç `nvgRoundedRect` çağrısının (iç dolgu + iki kenar çizgisi) hepsinde kullanıldı (satır 120–154).

## Tasarım kararı

`Widget::mFontSize`'taki mevcut desen birebir izlendi: `-1` değeri "temadaki `mTheme->mButtonCornerRadius` değerini kullan" demek. Yani yeni davranış varsayılan olarak eskisiyle aynı; `button->setCornerRadius(8)` gibi bir çağrı o düğmenin köşelerini geçersiz kılar. `cornerRadius == 0` durumunda `nvgRoundedRect` standart olarak düz dikdörtgene düşer (`r < 0.1f` kontrolü), yani 0 = keskin köşe beklendiği gibi çalışır.

## Doğrulanamayanlar

- **Derleme kontrolü yapılamadı:** `ext/eigen`, `ext/glfw`, `ext/nanovg`, `ext/pybind11` alt modülleri bu klasörde yok (`button.h → widget.h → common.h → <Eigen/Core>` ve `opengl.h → glad/GLFW` zinciri yüzünden tek dosya sözdizimi kontrolü bile derlenmiyor). Alt modülleri indirmeden bunu doğrulamanın bir yolu yok.
- Bu yüzden `nvgRoundedRect`'ın negatif/küçük yarıçap davranışını buradaki `ext/nanovg` kaynak kopyasından da teyit edemedim; yukarıdaki 0-yarıçap bilgisi standart nanovg davranışına dayanıyor.

Kapsam gereği bilinçli olarak dokunmadıklarım: `save()`/`load()` serileştirmesine `cornerRadius` eklenmedi (istenen bu değildi; eklenirse eski kayıtlarda `load` başarısız olurdu) ve `python/button.cpp` bağlamalarına iki `.def` satırı eklenmedi — isterseniz ikisini de tamamlayabilirim.