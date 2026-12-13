Şimdi `Button` sınıfına köşe yarıçapı üyesini, erişim metotlarını ekleyip çizimde kullanacağım. Python bağlamalarını da kontrol edeyim:

Değişiklikleri yapıyorum:

Şimdi `button.cpp` tarafı — kurucu ve çizim:

Son hali kontrol ediyorum:

Tamamdır. Yapılan değişiklikler:

- **include/nanogui/button.h:93-97** — `cornerRadius()` ve `setCornerRadius(float)` metotları eklendi; **button.h:163-164**'te `float mCornerRadius;` üyesi tanımlandı.
- **src/button.cpp:22** — Kurucuda `mCornerRadius(-1.0f)` ile başlatılıyor: `-1` değeri "temadaki `mButtonCornerRadius` değerini kullan" anlamına geliyor, dolayısıyla varsayılan görünüm değişmiyor.
- **src/button.cpp:120-121** — `draw()` içinde `cr` hesaplanıp üç `nvgRoundedRect` çağrısında (dolgu çerçevesinde `cr - 1`, kenarlıklarda `cr`) `mTheme->mButtonCornerRadius` yerine kullanılıyor.

Notlar:
- Serileştirmeye (`save`/`load`) ve Python bağlamalarına dokunmadım; eski kayıtlı dosyalarla uyumluluk bozulmasın diye `load` içine zorunlu yeni bir anahtar eklemedim.
- **Derleyerek doğrulayamadım**: `ext/nanovg`, `ext/glfw`, `ext/eigen`, `ext/pybind11` alt modülleri bu klasörde bulunmadığı için proje derlenemiyor; ayrıca pybind11 eksik olduğundan Python bağlamalarının derlenmesi de kontrol edilemedi.