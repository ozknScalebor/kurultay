Button sınıfının kaynak dosyalarını inceleyip köşe yarıçapı desteğini ekleyeceğim. Önce ilgili dosyaları okuyayım.

Şimdi tema sınıfını ve Python bağlamalarını kontrol edeyim; `mButtonCornerRadius`'ın nasıl tanımlandığına ve mevcut desenlere bakıyorum.

Yapı netleşti. Serileştirme deseninin nasıl olduğunu (yeni alan eklerken geriye dönük uyumluluğun nasıl ele alındığını) hızlıca kontrol edeyim:

Desen net: tüm alanlar katı `if (!s.get(...)) return false;` ile serileştiriliyor. Türetilen sınıfların ve `Button::draw` çağıran yerlerin farkındalığı için hızlı bir kontrol:

Kapsam netleşti: yalnızca `Button::draw` değişecek (imageview/tabwidget/tabheader kendi çizimlerinde tema değerini kullanmaya devam eder). Şimdi değişiklikleri yapıyorum.

**1. `include/nanogui/button.h`** — getter/setter ve üye değişkeni:

**2. `src/button.cpp`** — kurucu başlatması, çizim ve serileştirme:

**3. `python/button.cpp`** — Python bağlamaları:

Değişiklikleri doğrulamak için dosyaların son durumunu kontrol edeyim:

Tüm değişiklikler tamamlandı. Son bir genel kontrol için git durumuna bakayım:

`Button` sınıfına köşe yarıçapı desteği eklendi. Değişiklikler:

**`include/nanogui/button.h`**
- `cornerRadius()` ve `setCornerRadius(int)` metotları eklendi (satır 87 ve 95)
- `int mCornerRadius` üyesi eklendi (satır 184)
- `-1` özel değeri tema değerine (`mTheme->mButtonCornerRadius`) geri düşmeyi ifade eder — kod tabanındaki `mFontSize == -1` deseninin aynısı

**`src/button.cpp`**
- Kurucuda `mCornerRadius(-1)` başlatması eklendi; böylece varsayılan davranış değişmedi (tema yarıçapı 2 kullanılmaya devam eder)
- `draw()` içinde üç `nvgRoundedRect` çağrısı artık `mCornerRadius != -1 ? cr : tema değeri` üzerinden hesaplanan `cr` değerini kullanıyor:
  - İç dolgu dikdörtgeni 1 piksel içeride olduğundan yarıçapı 1 azaltılıyor (`crInner`); `cr == 0` (kare köşe) durumunda `cr - 1` ile negatif yarıçap nanovg'ye geçmesin diye 0'a sabitleniyor
  - Her iki kenarlık çizimi (`mBorderLight`, `mBorderDark`) `cr` kullanıyor
- `save()`/`load()`'a `cornerRadius` alanı eklendi (dosyadaki katı `if (!s.get(...)) return false;` deseniyle tutarlı — dikkat: `cornerRadius` alanı içermeyen eski kayıtlar `Button::load`'da artık başarısız olur)

**`python/button.cpp`**
- `cornerRadius`/`setCornerRadius` Python bağlamaları eklendi; `PopupButton`, `ToolButton` gibi türetilen sınıflar metotları otomatik alır

**Eksik alt modüller nedeniyle doğrulanamayanlar** (`ext/nanovg`, `ext/glfw`, `ext/eigen`, `ext/pybind11` bu klasörde yok, yeniden oluşturmadım):
- Proje derlenemediği için `button.cpp` ve Python bağlamalarının derleme kontrolü yapılamadı
- `nvgRoundedRect`'ın negatif yarıçapla gerçek davranışını nanovg kaynak kodundan teyit edemedim; bu yüzden negatif yarıçap durumunu kod tarafında engelledim
- Görsel/çalışma zamanı testi yapılamadı

Kullanım örneği: `button->setCornerRadius(10);` — temaya dönmek için `button->setCornerRadius(-1);`.