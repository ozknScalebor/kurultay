## TextBox'ta Metin Çizimi

`TextBox::draw(NVGcontext* ctx)` metodu `src/textbox.cpp:85` satırında başlar ve önce `Widget::draw(ctx)` çağrısını yapar. Çizim tamamen NanoVG fonksiyonlarıyla yapılır ve birkaç aşamadan oluşur:

### 1. Arka Plan / Çerçeve (src/textbox.cpp:85-115)

Metinden önce kutunun görsel durumu çizilir:
- **`nvgBoxGradient`** ile üç farklı boya hazırlanır: `bg` (normal), `fg1` (düzenlenebilir + odaklı veya spin basılı) ve `fg2` (geçersiz format durumu, `mValidFormat == false` iken kırmızımsı `nvgRGBA(255, 0, 0, 100)`).
- **`nvgBeginPath` + `nvgRoundedRect`** ile yuvarlatılmış köşeli dikdörtgen oluşturulur.
- **`nvgFillPaint` + `nvgFill`** ile seçilen boya uygulanır.

### 2. Spin Okları — Font İkonu Olarak (src/textbox.cpp:151-182)

`mSpinnable` ise (örn. `IntBox`, bkz. `src/example1.cpp:433-441`), yukarı/aşağı oklar ikon fontuyla çizilir:
- `nvgFontFace(ctx, "icons")` — ikon fontu seçilir (proje kuralı: ikonlar `nvgFontFace(ctx, "icons")` ile çizilir).
- `nvgFontSize(ctx, ... * icon_scale())` — font boyutu `mTheme->mButtonFontSize` veya `mFontSize` üzerinden hesaplanır.
- `utf8(mTheme->mTextBoxUpIcon)` / `utf8(mTheme->mTextBoxDownIcon)` — UTF-32 ikon kodu UTF-8'e çevrilir (`include/nanogui/common.h` içindeki `utf8(int)` yardımcısı).
- `nvgText(ctx, iconPos.x(), iconPos.y(), icon.data(), nullptr)` ile glifler çizilir.
- Renk `nvgFillColor` ile hover/spinning durumuna göre `mTheme->mTextColor` veya `mTheme->mDisabledTextColor` seçilir.

### 3. Asıl Metin — Hizalama, Renk, Kırpma (src/textbox.cpp:184-210)

- **Font:** `nvgFontSize(ctx, fontSize())` ve `nvgFontFace(ctx, "sans")` — normal metin için ikon fontundan "sans" fontuna dönülür.
- **Renk:** `nvgFillColor(ctx, ...)` — `mEnabled && (!mCommitted || !mValue.empty())` ise `mTheme->mTextColor`, aksi halde `mTheme->mDisabledTextColor`.
- **Hizalama:** `mAlignment` değerine göre `nvgTextAlign` çağrılır:
  - `Alignment::Left` → `NVG_ALIGN_LEFT | NVG_ALIGN_MIDDLE`, `drawPos.x() += xSpacing + spinArrowsWidth`
  - `Alignment::Right` → `NVG_ALIGN_RIGHT | NVG_ALIGN_MIDDLE`, `drawPos.x() += mSize.x() - unitWidth - xSpacing`
  - `Alignment::Center` → `NVG_ALIGN_CENTER | NVG_ALIGN_MIDDLE`, `drawPos.x() += mSize.x() * 0.5f`
  
  (`mUnits` genişliği `unitWidth` hesaba katılır — bu genişlik `preferredSize`'da `nvgTextBounds` ile ölçülür, `src/textbox.cpp:60-66`.)
- **Kırpma (clipping):** Taşan metni gizlemek için:
  ```cpp
  nvgSave(ctx);
  nvgIntersectScissor(ctx, clipX, clipY, clipWidth, clipHeight);
  ```
  Kırpma alanı `mPos`, `mSize`, `xSpacing`, `unitWidth` ve `spinArrowsWidth`'ten hesaplanır (satır 205-208).

Gösterilen kod kesiti `nvgIntersectScissor` çağrısında kesiliyor; `mValue` metninin kendisini çizen `nvgText(...)` çağrısı bu kırpma bloğunun hemen ardından gelir (kesitte görünmüyor).

### 4. Metin Ölçümü — `preferredSize` (src/textbox.cpp:59-79)

Layout hesabı için metin genişliği **`nvgTextBounds(ctx, 0, 0, mValue.c_str(), nullptr, nullptr)`** ile ölçülür; `mUnitsImage` varsa **`nvgImageSize`** kullanılır. Kutu yüksekliği `fontSize() * 1.4f` olarak belirlenir.

### Özet Fonksiyon Listesi

| Amaç | Fonksiyon |
|---|---|
| Arka plan boyası | `nvgBoxGradient`, `nvgRoundedRect`, `nvgFillPaint`, `nvgFill` |
| Font/boyut seçimi | `nvgFontFace` ("icons" / "sans"), `nvgFontSize` |
| Hizalama | `nvgTextAlign` (`NVG_ALIGN_LEFT/RIGHT/CENTER/MIDDLE`) |
| Renk | `nvgFillColor` |
| Metin/ikon çizimi | `nvgText` |
| Metin ölçümü | `nvgTextBounds` |
| Kırpma | `nvgSave`, `nvgIntersectScissor` (sonrasında muhtemelen `nvgRestore`) |