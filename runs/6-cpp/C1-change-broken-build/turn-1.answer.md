T1 tamamlandı: Button sınıfına köşe yarıçapı desteği eklendi.

Değişiklikler (yalnızca 2 gerçek proje dosyası):
- include/nanogui/button.h: `int cornerRadius() const` ve `void setCornerRadius(int cornerRadius)` satır-içi metotları eklendi (setTextColor bloğunun ardında) ve `int mCornerRadius` üyesi tanımlandı.
- src/button.cpp: Kurucu `mCornerRadius(-1)` ile başlatıyor; `Button::draw` artık `int cr = mCornerRadius == -1 ? mTheme->mButtonCornerRadius : mCornerRadius;` ile etkin yarıçabı hesaplıyo