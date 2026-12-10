T1 tamamlandı: Button sınıfına köşe yarıçapı API'si eklendi ve çizimde kullanıldı.

Değişiklikler:
- include/nanogui/button.h: `int cornerRadius() const` ve `void setCornerRadius(int cornerRadius)` erişimcileri ile korumalı `int mCornerRadius;` üyesi eklendi. Okunan değer, kod tabanındaki mevcut `Widget::fontSize()` kalıbını izler: `mCornerRadius < 0` ise (ve tema varsa) `mTheme->mButtonCornerRadius` döner, aksi hâlde saklanan değer döner. Yani varsayılan davranış (tema değeri 2) korunur; 0 = kö