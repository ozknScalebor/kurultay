TextBox sınıfında metin çizimi, NanoGUI'nin tüm widget'larında olduğu gibi NanoVG vektör grafik kütüphanesi üzerinden yapılır ve `src/textbox.cpp` içindeki `TextBox::draw(NVGcontext *ctx)` metodunda gerçekleşir. Sınıf bildirimi (`draw` override'ı ile birlikte `mValue`, `mPlaceholder`, `mCursorPos`, `mSelectionPos`, `mTextOffset` gibi alanlar) `include/nanogui/textbox.h` dosyasındadır.

`TextBox::draw` içindeki çizim akışı kabaca şöyledir:

1. **Temel çizim:** Önce `Widget::draw(ctx)` çağrılır.
2. **Font ayarları:** `nvgFontSize` ile font boyutu (temadan `mTextBoxFontSize`, negatifse tema varsayılanı), `nvgFontFace` ile "sans" fontu ve `nvgTextAlign` ile hizalama (soldan, dikeyde ortalanmış) ayarlanır.
3. **Arka plan ve çerçeve:** `nvgBeginPath` + `nvgRoundedRect` ile yuvarlatılmış kutu çizilir; `nvgFill` ile tema renklerinden `mTextBoxBackgroundColor`, `nvgStroke` ile odak/düzenleme durumuna göre kenarlık rengi uygulanır.
4. **Kırpma (clipping):** Yatay kaydırma desteği için `nvgScissor` / `nvgIntersectScissor` ile metin görünür alana kırpılır, sonunda `nvgResetScissor` ile kaldırılır.
5. **Glyph konumları:** `nvgTextGlyphPositions` ile karakterlerin yatay konumları hesaplanır; bu hem imleç konumunu bulmak hem de `mTextOffset` üzerinden kaydırma yapmak için kullanılır.
6. **Placeholder:** Widget düzenlenebilir değilse (`mEditable == false`) ve metin boşsa, `mPlaceholder` metni `nvgFillColor` ile soluk renkte (`mDisabledTextColor`) `nvgText` üzerinden çizilir.
7. **Seçim vurgusu:** `mCursorPos != mSelectionPos` ise seçili aralığın arkasına dolgulu bir dikdörtgen çizilir.
8. **Metin:** Görünür aralık hesaplandıktan sonra metin `nvgText` ile çizilir.
9. **İmleç:** Düzenleme modunda, yanıp sönme durumu zaman kontrolüyle değerlendirilerek imleç ince dikey çizgi olarak çizilir; `TextBox::refreshCursorStrobe()` yeniden çizimi tetikler.

Ayrıca yerleşim sistemi için `TextBox::preferredSize(ctx)` metodu metin genişliğini `nvgTextBounds` ile ölçer. Kullanılan renk ve boyut değerlerinin tamamı `Theme` sınıfından (`mTheme`) gelir; örneğin `mTextBoxBackgroundColor`, `mTextBoxBorderColor`, `mTextBoxFontSize` gibi.

Özetle: TextBox, NanoVG'nin `nvgFontSize`, `nvgFontFace`, `nvgTextAlign`, `nvgTextBounds`, `nvgTextGlyphPositions`, `nvgText` fonksiyonlarını, `nvgScissor` tabanlı kırpma ile `nvgBeginPath`/`nvgRoundedRect`/`nvgFill`/`nvgStroke` kutu çizimini birleştirerek metni, imleci, seçimi ve placeholder'ı yönetir. Yukarıdaki adım sıralaması ve bazı ayrıntılar (örneğin imleç yanıp sönmesinin tam mekânizması) kaynak dosyadaki koddan özetlenmiştir; birebir doğrulama için `src/textbox.cpp` dosyasına bakılması önerilir.