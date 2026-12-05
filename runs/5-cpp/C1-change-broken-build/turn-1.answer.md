Button sınıfına köşe yarıçapı desteği eklendi ve çizimde kullanıldı.

Değişiklikler (yalnızca 2 gerçek proje dosyası):
- include/nanogui/button.h: `int mCornerRadius` üyesi (``-1`` = tema varsayılanı anlamında; `mIconPosition` ile `mPushed` arasına, `Widget::mFontSize` deseniyle), `int cornerRadius() const` getter bildirimi ve inline `void setCornerRadius(int cornerRadius)` setter eklendi; her ikisi de proje üslubuna uygun `\brief` docstring'li.
- src/button.cpp: Kurucu `mCornerRadius(-1)` ile b