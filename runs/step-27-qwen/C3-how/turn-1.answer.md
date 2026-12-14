TextBox sınıfının kaynak dosyalarına bakıyorum.

Metin çizimi tamamen `TextBox::draw(NVGcontext* ctx)` içinde yapılıyor (`src/textbox.cpp`), arkada NanoVG'nin text API'si çalışıyor. Akış şöyle:

## 1. Font ve hizalama kurulumu

```cpp
nvgFontSize(ctx, fontSize());
nvgFontFace(ctx, "sans");
Vector2i drawPos(mPos.x(), mPos.y() + mSize.y() * 0.5f + 1);
float xSpacing = mSize.y() * 0.3f;
```

Bunun ardından `mAlignment`'a göre `nvgTextAlign` ayarlanıyor: `Alignment::Left` → `NVG_ALIGN_LEFT | NVG_ALIGN_MIDDLE`, `Right` → `NVG_ALIGN_RIGHT | NVG_ALIGN_MIDDLE`, `Center` → `NVG_ALIGN_CENTER | NVG_ALIGN_MIDDLE` (varsayılan).

Metin rengi `nvgFillColor` ile temadan geliyor: etkin ve (commit edilmiş + boş değil) ise `mTheme->mTextColor`, değilse `mTheme->mDisabledTextColor`.

## 2. Kırpma (clipping)

Yazı kutunun dışına taşmaması için:

```cpp
nvgSave(ctx);
nvgIntersectScissor(ctx, clipX, clipY, clipWidth, clipHeight);
```

Sonunda `nvgRestore(ctx)`. `clipWidth` hesabında `unitWidth` (birim metni/görseli) ve `spinArrowsWidth` düşülüyor.

## 3. Asıl metin — iki durum

**Commit edilmiş durum (`mCommitted == true`):** Tek bir çağrı, değer boşsa placeholder basılıyor:

```cpp
nvgText(ctx, drawPos.x(), drawPos.y(),
    mValue.empty() ? mPlaceholder.c_str() : mValue.c_str(), nullptr);
```

**Düzenleme durumu (`mCommitted == false`):** Burada `mValueTemp` çiziliyor ve imleç/seçim hesapları yapılıyor:

- `nvgTextBounds(ctx, ..., mValueTemp.c_str(), nullptr, textBound)` — metnin sınırları ve satır yüksekliği (`lineh = textBound[3] - textBound[1]`)
- `nvgTextGlyphPositions(ctx, ..., glyphs, maxGlyphs)` — her glifin x konumu (`NVGglyphPosition glyphs[1024]`)
- `updateCursor(...)` + `cursorIndex2Position(...)` + `position2CursorIndex(...)` — fare konumundan imleç indeksi, indeksten x konumu (bu üçü `textbox.cpp`'deki yardımcı metotlar)
- `mTextOffset` — imleç görünür alanın dışına çıkarsa yatay kaydırma (metin `drawPos.x() += mTextOffset` ile kaydırılarak çiziliyor)
- Ardından tekrar `nvgText(..., mValueTemp.c_str(), nullptr)` ile metin basılıyor
- **Seçim vurgusu:** `nvgBeginPath` + `nvgRect` + `nvgFillColor(nvgRGBA(255,255,255,80))` + `nvgFill`
- **İmleç (caret):** `nvgBeginPath` + `nvgMoveTo`/`nvgLineTo` + `nvgStrokeColor(nvgRGBA(255,192,0,255))` + `nvgStrokeWidth(1.0f)` + `nvgStroke` — sarı düşey çizgi

## 4. Metnin yanındaki öğeler

- **`mUnits`:** `nvgTextBounds` ile genişliği ölçülüp `nvgTextAlign(NVG_ALIGN_RIGHT|...)` ile `nvgText` ile sağa basılıyor.
- **`mUnitsImage`:** `nvgImageSize` + `nvgImagePattern` + `nvgFillPaint` + `nvgFill` ile çiziliyor.
- **Spin okları (`mSpinnable && !focused()`):** Font geçici olarak `nvgFontFace(ctx, "icons")`'a çevriliyor, `mTheme->mTextBoxUpIcon` / `mTextBoxDownIcon` ikonları `utf8()` ile `nvgText` ile çiziliyor, sonra `nvgFontFace(ctx, "sans")` geri yükleniyor.

## 5. Ölçüm tarafı

`preferredSize(NVGcontext*)` içinde de `nvgTextBounds` kullanılıyor — hem `mValue` hem `mUnits` genişliği widget'ın istenen boyutunu hesaplamak için ölçülüyor.

Özetle kullanılan NanoVG metin fonksiyonları: **`nvgFontSize`, `nvgFontFace`, `nvgTextAlign`, `nvgFillColor`, `nvgText`, `nvgTextBounds`, `nvgTextGlyphPositions`** (kırpma için `nvgSave`/`nvgIntersectScissor`/`nvgRestore`, imleç ve seçim için de path çizim primitifleri).

Not: Bu inceleme salt okumaydı, projede değişiklik yapmadım.