TextBox sınıfının metin çizimini incelemek için önce ilgili kaynak dosyaları bulup okuyacağım.

Şimdi `TextBox::draw` metodunun tamamını ve başlık dosyasını okuyacağım.

Bir de `updateCursor` ve `cursorIndex2Position` yardımcı fonksiyonlarını görmek için dosyanın kalanını okuyayım.

Son olarak `updateCursor`/`cursorIndex2Position` yardımcılarının gövdesine bakayım.

İnceleme tamamlandı. `TextBox` sınıfının metin çizimi `D:\a\_temp\run-work\nanogui\nanogui\src\textbox.cpp` içindeki `TextBox::draw(NVGcontext* ctx)` (84. satır) fonksiyonunda yapılıyor. Özet:

## Metin çizim akışı (`src/textbox.cpp:84-283`)

**1. Font kurulumu (116-117)**
```cpp
nvgFontSize(ctx, fontSize());
nvgFontFace(ctx, "sans");
```
Metin, NanoVG'nin "sans" fontuyla çiziliyor.

**2. Units (birim) metni (139-146)** — `mUnits` boş değilse:
- `nvgTextBounds(ctx, 0, 0, mUnits.c_str(), nullptr, nullptr)` ile genişlik ölçülüyor
- `nvgTextAlign(ctx, NVG_ALIGN_RIGHT | NVG_ALIGN_MIDDLE)` + `nvgText(...)` ile kutunun sağ tarafına çiziliyor (`nvgFillColor` ile yarı saydam renk)

**3. Spin okları (150-180)** — `mSpinnable && !focused()` ise:
- `nvgFontFace(ctx, "icons")` ve `nvgFontSize(ctx, ... * icon_scale())` ile ikon fontuna geçiliyor
- Yukarı/aşağı ok ikonları (`mTheme->mTextBoxUpIcon` / `mTextBoxDownIcon`, `utf8()` ile dönüştürülerek) `nvgTextAlign(NVG_ALIGN_LEFT | NVG_ALIGN_MIDDLE)` + `nvgText(...)` ile çiziliyor
- Sonra tekrar "sans" fontuna dönülüyor

**4. Hizalama (182-195)** — `mAlignment`'a göre `nvgTextAlign` ayarlanıyor:
- `Alignment::Left` → `NVG_ALIGN_LEFT | NVG_ALIGN_MIDDLE`
- `Alignment::Right` → `NVG_ALIGN_RIGHT | NVG_ALIGN_MIDDLE`
- `Alignment::Center` → `NVG_ALIGN_CENTER | NVG_ALIGN_MIDDLE`

**5. Metin rengi (197-200)** — `nvgFillColor` ile `mTheme->mTextColor` veya `mTheme->mDisabledTextColor`.

**6. Kırpma (kliplama, 202-212)** — `nvgSave` + `nvgIntersectScissor` ile metnin kutu dışına taşmaması sağlanıyor; `drawPos.x() += mTextOffset` ile kaydırma uygulanıyor.

**7. Metnin kendisinin çizilmesi — iki durum:**

- **`mCommitted == true` (düzenleme yok, 214-216):** Tek bir `nvgText` çağrısı; `mValue` boşsa `mPlaceholder` çiziliyor:
  ```cpp
  nvgText(ctx, drawPos.x(), drawPos.y(),
      mValue.empty() ? mPlaceholder.c_str() : mValue.c_str(), nullptr);
  ```

- **`mCommitted == false` (düzenleme modu, 217-281):**
  - `nvgTextBounds` → metin sınırları ve satır yüksekliği (`lineh`)
  - `nvgTextGlyphPositions` → her glyph'in x konumu `NVGglyphPosition glyphs[1024]` dizisine alınıyor
  - `updateCursor(...)` (566. satır, korumalı yardımcı) → fare konumundan imleç/seçim indekslerini günceller
  - `cursorIndex2Position(...)` (596. satır) → imlecin ekran x koordinatını hesaplar; `mTextOffset` kaydırılarak metin kutu içinde kaydırılır
  - `nvgText(...)` → `mValueTemp` asıl metin olarak çizilir
  - Seçim varsa: `nvgRect` + `nvgFill` ile yarı saydam beyaz (RGBA 255,255,255,80) seçim kutusu
  - İmleç: `nvgMoveTo`/`nvgLineTo` + `nvgStrokeColor(nvgRGBA(255,192,0,255))` + `nvgStrokeWidth(1.0f)` + `nvgStroke` ile turuncu dikey çizgi
- `nvgRestore` ile kırpma kaldırılır.

**Ek:** `preferredSize` (62-82) de metni *ölçmek* için `nvgTextBounds` ve birim görseli için `nvgImageSize` kullanır; ayrıca kutu zemini/kenarı `nvgBoxGradient`, `nvgRoundedRect`, `nvgFillPaint`, `nvgFill`, `nvgStroke` ile metinden önce çizilir (87-114).

## Kullanılan temel NanoVG fonksiyonları
`nvgText`, `nvgTextBounds`, `nvgTextGlyphPositions`, `nvgTextAlign`, `nvgFontSize`, `nvgFontFace`, `nvgFillColor`, `nvgSave`/`nvgRestore`, `nvgIntersectScissor` (+ imleç/seçim için `nvgRect`, `nvgFill`, `nvgMoveTo`, `nvgLineTo`, `nvgStroke`).

**Sınırlama notu:** `ext/nanovg` alt modülü bu klasörde bulunmadığı için bu NanoVG fonksiyonlarının iç implementasyonlarını doğrulayamadım; yalnızca bu repodaki çağrı biçimlerini inceleyebildim. Benzer şekilde `ext/glfw`, `ext/eigen`, `ext/pybind11` de eksik olduğundan derleme çalıştırması yapılmadı (soru yalnızca kaynak kod okumayı gerektirdiği için gerekli de değildi).