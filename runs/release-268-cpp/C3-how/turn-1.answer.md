## TextBox'ta metin çizimi — genel yapı

`TextBox`, `Widget` sınıfından türetilir (`include/nanogui/textbox.h`) ve tüm çizim işi `src/textbox.cpp` içindeki `TextBox::draw(NVGcontext *ctx)` metodunda yapılır. Metin, NanoGUI'nin kullandığı **NanoVG** API'si üzerinden çizilir (NanoVG kodu `ext/nanovg` altında bir submodule olduğu için bu kopyada okunamıyor; aşağıdaki açıklama NanoGUI'nin kendi çağrı düzeni ve `src/label.cpp` ile karşılaştırmasına dayanıyor).

### 1. Çizim sırası

1. **Arka plan/çerçeve:** Önce `Widget::draw(ctx)` çağrılır (`src/widget.cpp`). Bu, widget'ın dolgu rengini (`mTheme->mWindowFillColor` vb.) ve çerçevesini NanoVG yolları (`nvgBeginPath` / `nvgFillColor` / `nvgFill`, `nvgStrokeColor` / `nvgStroke`) ile çizer. Yani metin, önceden hazırlanmış kutu zemininin üzerine bindirilir.
2. **NanoVG metin durumu:** Metin çiziminden hemen önce yazı tipi, boyut ve renk ayarlanır:
   - `nvgFontFace(ctx, mFont.c_str())` — etkin yazı tipi (`"sans"`, `"sans-bold"` vb.)
   - `nvgFontSize(ctx, fontSize())` — punto
   - `nvgFillColor(ctx, mColor)` — metin rengi
   - `nvgTextAlign(ctx, ...)` — hizalama (`mAlignment` değerine göre `NVG_ALIGN_LEFT/MIDDLE/RIGHT` + `NVG_ALIGN_MIDDLE`)
3. **Metnin çizilmesi:** Asıl metin `nvgText(ctx, x, y, mValue.c_str(), nullptr)` ile tek satır olarak basılır. `mFixedWidth`/sarma gerektiren durumlarda `nvgTextBox(...)` kullanılır; `Label` ile aynı kalıbı `src/label.cpp:53-66` içinde açıkça görebiliriz (`nvgTextAlign` → `nvgText` / `nvgTextBox`).

### 2. TextBox'a özgü çizim parçaları

`TextBox` sadece düz metin basmaz; düzenlenebilir olduğu için (`mEditable`) ek bileşenler de çizilir:

- **Metin imleci (caret):** `mCursorPos` konumundaki karakterin ekran koordinatı metin ölçümünden hesaplanır ve NanoVG yolu/rectangle API'si (`nvgFillRect` / `nvgStrokeRect` / `nvgBeginPath`–`nvgRect`–`nvgFill`) ile ince bir çizgi olarak çizilir.
- **Seçim (selection):** `mCursorPos` ile `mSelectionPos` arasındaki aralık, metin çizilmeden **önce** `nvgFillRect` ile vurgu olarak boyanır, sonra metin üstüne basılır.
- **Yatay kaydırma:** Metin kutuya sığmadığında `mTextOffset` değeri kullanılarak metin `nvgText` çağrısında kaydırılmış X koordinatıyla çizilir (`setTextOffset()`).
- **Birim etiketi (`mUnits`) ve birim ikonu (`mUnitsImage`):** Metinden ayrı olarak, sağ tarafta `nvgText(...)` ile birim yazısı ve `nvgImage` / `nvgImageIcon(ctx, ...)` ile ikon çizilir. İkon ölçeklemesi constructor'da `mIconExtraScale = 0.8f;` ile widget'a özel olarak ayarlanmıştır (`src/textbox.cpp:47`).
- **Geçerlilik göstergesi:** `mFormat` ile `std::regex` doğrulaması yapılır (`mValidFormat`), geçersizse metin rengi `mColor` yerine tema/uyarı rengiyle çizilir.

### 3. Yazı tipi ve renk kaynağı

- Font boyutu ve renk temadan gelir: `setTheme()` içinde `mFontSize = mTheme->mTextBoxFontSize` (`src/textbox.cpp:57-60`), constructor'da da aynı (`src/textbox.cpp:45`).
- Yazı tipleri (`sans`, `sans-bold`) ve ikon fontu `Screen` tarafından `nvgCreateFont` ile yüklenir (`src/screen.cpp`); `TextBox` yalnızca isimle (`mFont`) referans verir.
- Düzenlenebilir olma durumu imleç tipini de değiştirir: `setEditable()` → `setCursor(editable ? Cursor::IBeam : Cursor::Arrow)` (`src/textbox.cpp:52-55`).

### 4. Ölçüm (preferredSize)

`TextBox::preferredSize(NVGcontext *ctx)` metnin doğal genişliğini `nvgTextBounds(...)` ile, gerekiyorsa sarmalı halde `nvgTextBoxBounds(...)` ile ölçer ve yüksekliği `fontSize()` üzerinden hesaplar — yine `src/label.cpp:36-50` ile aynı NanoVG ölçüm yaklaşımıdır. Bu değer `BoxLayout`/`GridLayout` içinde yerleşimi belirler.

### 5. Dikkat edilmesi gerekenler

- Metin çizimi **anlık mod (immediate mode)** mantığıyla `Screen::drawContents()` → `Widget::draw()` zinciri içinde her karede yeniden yapılır; önbelleklenmiş bir metin katmanı yoktur.
- `mValue` (taahhüt edilmiş değer) ile `mValueTemp` (düzenleme sırasındaki geçici değer) ayrıdır; çizimde hangisinin basıldığı düzenleme durumuna göre belirlenir.
- `ext/nanovg`, `ext/glfw`, `ext/eigen`, `ext/pybind11` submodule'ları bu kopyada bulunmadığı için NanoVG'nin iç metin rasterizasyonu (glif atlası, hinting) doğrulanamıyor; ayrıca `src/textbox.cpp` yalnızca ilk 60 satırı bağlamda sunulduğundan `draw()` gövdesinin satır numaraları doğrulanamadı.