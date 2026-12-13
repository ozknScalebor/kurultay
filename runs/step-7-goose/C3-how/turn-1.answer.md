Analyzer C++ parser'ı desteklemiyor; dosyaları doğrudan okuyorum.

Kabuk cmd; cmd sözdizimiyle devam ediyorum.

Metin çizimi tek bir yerde yoğunlaşıyor: **`TextBox::draw(NVGcontext* ctx)`** (`src/textbox.cpp`, satır 84–283). Tüm çizim NanoVG'nin immediate-mode API'si (`nvg*` fonksiyonları) üzerinden yapılıyor.

## Çizim akışı (`TextBox::draw`)

**1. Arka plan ve çerçeve**
- `Widget::draw(ctx)` (üst sınıf), `nvgBoxGradient` ile gölge/gradient boyası, `nvgFillPaint` + `nvgFill`; kenar için `nvgRoundedRect` + `nvgStrokeColor`/`nvgStroke`.

**2. Yazı tipi kurulumu (satır 116–117)**
```cpp
nvgFontSize(ctx, fontSize());
nvgFontFace(ctx, "sans");
```

**3. Sağdaki birim (units) göstergesi (satır 124–146)**
- Görüntü varsa: `nvgImageSize`, `nvgImagePattern`, `nvgRect`, `nvgFill`
- Metin ise: `nvgTextBounds` ile genişlik ölçümü, `nvgTextAlign(NVG_ALIGN_RIGHT | NVG_ALIGN_MIDDLE)` ve `nvgText` ile çizim

**4. Spin okları (satır 150–180)** — `mSpinnable && !focused()` ise:
- `nvgFontFace(ctx, "icons")` + tema ikonları (`mTextBoxUpIcon`/`mTextBoxDownIcon`) `nvgTextAlign(NVG_ALIGN_LEFT | NVG_ALIGN_MIDDLE)` ve `nvgText` ile çizilir.

**5. Hizalama ve renk (satır 182–200)**
- `mAlignment`'a göre `nvgTextAlign` (LEFT/RIGHT/CENTER, dikeyde hep MIDDLE)
- `nvgFillColor` ile tema rengi (`mTheme->mTextColor` / `mDisabledTextColor`)

**6. Kırpma (satır 202–209)**
- `nvgSave` + `nvgIntersectScissor` ile metin yalnızca kutunun görünen alanına çizilir.

**7. İki ana dal**

- **`mCommitted == true`** (satır 214–216): doğrudan `nvgText(...)` — değer boşsa `mPlaceholder` çizilir.
- **Düzenleme modu** (satır 217–281): asıl iş burada:
  1. `nvgTextBounds` → metnin sınırları (`lineh = textBound[3] - textBound[1]`)
  2. `nvgTextGlyphPositions` → her glifin x konumu `NVGglyphPosition glyphs[1024]` dizisine yazılır (`nglyphs` adet)
  3. `updateCursor(ctx, ...)` → fare duruma göre `mCursorPos`/`mSelectionPos` günceller (içinde `position2CursorIndex` kullanılır)
  4. `cursorIndex2Position` ile önceki/sonraki imleç x'i hesaplanıp `mTextOffset` ayarlanır → imleç görünür kalacak şekilde metin kaydırılır
  5. `nvgText(ctx, drawPos.x(), drawPos.y(), mValueTemp.c_str(), nullptr)` → **metnin kendisi bu çağrıyla çizilir**
  6. Offset'li konum için `nvgTextBounds` + `nvgTextGlyphPositions` yeniden hesaplanır
  7. **Seçim**: `nvgRect` + `nvgFill` (yarı saydam beyaz, `nvgRGBA(255,255,255,80)`)
  8. **İmleç**: `nvgBeginPath`/`nvgMoveTo`/`nvgLineTo` + `nvgStroke` (sarı, `nvgRGBA(255,192,0,255)`, 1 px)

**8.** `nvgRestore(ctx)` ile kırpma kaldırılır.

## Yardımcı fonksiyonlar (`textbox.h`'da protected, `textbox.cpp`'de tanımlı)

| Fonksiyon | Satır | Görevi |
|---|---|---|
| `updateCursor` | 566 | Fare basma/sürükleme olaylarını imleç indeksine çevirir |
| `cursorIndex2Position` | 596 | Glif indeksi → ekran x koordinatı |
| `position2CursorIndex` | 607 | Ekran x koordinatı → glif indeksi |

## Özet

Metin çizimi tek `nvgText` çağrısıyla, tek satır olarak yapılıyor; zenginlik glif konumları (`nvgTextGlyphPositions`) üzerinden **imleç, seçim ve otomatik yatay kaydırma** hesaplamalarından geliyor. İmleç–indeks dönüşümleri `cursorIndex2Position`/`position2CursorIndex` ile yapılır.

⚠️ Not: Tüm `nvg*` fonksiyonları `ext/nanovg` alt modülünden geliyor; bu alt modül (glfw, eigen, pybind11 ile birlikte) bu klasörde bulunmadığı için bu fonksiyonların iç implementasyonlarını doğrulayamadım — yukarıdaki analiz yalnızca `textbox.cpp`/`textbox.h` içindeki kullanımlara dayanıyor.