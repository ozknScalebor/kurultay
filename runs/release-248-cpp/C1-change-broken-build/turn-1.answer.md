**Yapılan değişiklik (teslim edilen gerçek proje dosyaları):**

1. **include/nanogui/button.h**
   - `Button` sınıfına `int cornerRadius() const;` (getter) ve `void setCornerRadius(int cornerRadius)` (setter) eklendi (`iconPosition`/`setIconPosition` bloğunun ardına, sınıfın diğer getter/setter çiftleriyle aynı stilde).
   - Korumalı alana `int mCornerRadius;` üyesi eklendi (`mTextColor`'dan sonra).

2. **src/button.cpp**
   - Kurucuda `mCornerRadius(-1)` başlatılıyor.
   - `int Button::cornerRa