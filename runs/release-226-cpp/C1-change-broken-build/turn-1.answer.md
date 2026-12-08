Button sınıfına köşe yarıçapı desteği eklendi ve çizim bu değer üzerinden yapılacak şekilde değiştirildi.

DEĞİŞİKLİKLER
- include/nanogui/button.h: `int cornerRadius() const;` ve `void setCornerRadius(int cornerRadius)` erişimcileri eklendi (iconPosition erişimcilerinin ardından); `int mCornerRadius` üyesi `mFlags`'ten sonra tanımlandı.
- src/button.cpp: Kurucuda `mCornerRadius(-1)` ilklendiriliyor. Yeni `Button::cornerRadius()` tanımı, kod tabanındaki `Widget::fontSize` desenini izliyor: `-1`