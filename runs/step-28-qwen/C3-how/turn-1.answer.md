TextBox sınıfının kaynak kodunu inceleyip metin çizim akışını açıklayacağım.

Metin çizimi tamamen `TextBox::draw(NVGcontext* ctx)` içinde, **NanoVG** (nanovg) API'si üzerinden yapılıyor. `src/textbox.cpp`'ye göre akış şöyle:

## 1. Font kurulumu (~satır 106)

```cpp
nvgFontSize(ctx, fontSize());
nvgFontFace(ctx, "sans");   // font boyutu theme'den: mTheme->mTextBoxFontSize
```

## 2. Metnin kendisini çizen fonksiyon: `nvgText`

Ana metin tek bir çağrıyla çiziliyor (~satır 199):

```cpp
nvgText(ctx, drawPos.x(), drawPos.y(),
    mValue.empty() ? mPlaceholder.c_str() : mValue.c_str(), nullptr);
```

- **Committed** (düzenleme yok) durumda `mValue` çizilir; boşsa `mPlaceholder` gösterilir.
- **Düzenleme modunda** (`mCommitted == false`) geçici değer `mValueTemp` çizilir (~satır 253).

Rengi `nvgFillColor` belirler: aktifken `mTheme->mTextColor`, pasifken `mTheme->mDisabledTextColor`.

## 3. Hizalama: `nvgTextAlign` (~satır 170)

`mAlignment`'a göre `NVG_ALIGN_LEFT/RIGHT/CENTER` + `NVG_ALIGN_MIDDLE`; `drawPos.x()` de bu seçime göre kaydırılır.

## 4. Ölçüm fonksiyonları

- `nvgTextBounds(ctx, x, y, str, nullptr, bounds)` — metin genişliği/yüksekliği ölçmek için. Hem `preferredSize()`'da (widget boyutu hesabı) hem `draw()` içinde (satır genişliği, kaydırma hesabı) kullanılıyor.
- `nvgTextGlyphPositions(...)` — düzenleme modunda her glifin x konumunu alır (~satır 217); imleç konumu ve seçim hesabı bu glif dizisi üzerinden yapılır (maksimum 1024 glif).

## 5. Kırpma (clipping) (~satır 189)

```cpp
nvgSave(ctx);
nvgIntersectScissor(ctx, clipX, clipY, clipWidth, clipHeight);  // kutuya sığmayan kısmı gizle
...
nvgRestore(ctx);
```

Düzenleme sırasında metin `mTextOffset` ile yatay kaydırılır: imleç ekran dışına çıkarsa offset otomatik güncellenir (auto-scroll, ~satır 227–231).

## 6. İmleç (caret) ve seçim çizimi

Bunlar da `nvgText` değil, ham çizim çağrılarıyla yapılır:

- **Seçim:** `nvgBeginPath` + `nvgRect` + `nvgFill` ile yarı saydam beyaz dikdörtgen (`nvgRGBA(255,255,255,80)`, ~satır 264).
- **İmleç:** `nvgBeginPath` + `nvgMoveTo`/`nvgLineTo` + `nvgStroke` ile turuncu dikey çizgi (`nvgRGBA(255,192,0,255)`, ~satır 273).

Glif dizisi ile indeks↔piksel dönüşümü yapan yardımcılar: `updateCursor()`, `cursorIndex2Position()`, `position2CursorIndex()`.

## 7. Yan öğeler (yine `nvgText` ile)

- **Birim etiketi (`mUnits`)**: `NVG_ALIGN_RIGHT` ile kutunun sağına çizilir (~satır 134); `mUnitsImage` varsa bunun yerine `nvgImagePattern` + `nvgFill` ile resim çizilir.
- **Spin okları (`mSpinnable`)**: font yüzü `"icons"`'a geçilerek (`nvgFontFace(ctx, "icons")`) temadaki `mTextBoxUpIcon`/`mTextBoxDownIcon` glifleri `nvgText` ile çizilir (~satır 141–167).

Özetle: metnin asıl çizimi `nvgFontSize` → `nvgFontFace` → `nvgTextAlign` → `nvgFillColor` → `nvgText` zinciriyle; imleç/seçim/otomatik kaydırma ise `nvgTextBounds` + `nvgTextGlyphPositions` ölçümlerine dayanan `updateCursor`/`cursorIndex2Position`/`position2CursorIndex` yardımcılarıyla yapılıyor.