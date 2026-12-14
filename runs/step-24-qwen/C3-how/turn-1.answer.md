TextBox sınıfının metin çizimini inceleyeceğim; ilgili kaynak dosyalarına bakıyorum.

Metin çizimi `TextBox::draw(NVGcontext* ctx)` içinde yapılır (src/textbox.cpp, 68. satırdan itibaren) ve tüm çizim **NanoVG** API'si üzerinden gerçekleşir. Akış şöyle:

## 1. Yazı tipi kurulumu
```cpp
nvgFontSize(ctx, fontSize());
nvgFontFace(ctx, "sans");
```
Font boyutu `fontSize()`'tan, font adı sabit olarak `"sans"` gelir. Spin okları için geçici olarak `"icons"` fontuna geçilir, sonra geri dönülür.

## 2. Ana metin çizimi — `nvgText()`
- **Commit edilmiş durumda** (`mCommitted == true`): tek satır:
  ```cpp
  nvgText(ctx, drawPos.x(), drawPos.y(),
      mValue.empty() ? mPlaceholder.c_str() : mValue.c_str(), nullptr);
  ```
  Yani değer boşsa `mPlaceholder`, doluysa `mValue` çizilir.
- **Düzenleme modunda** (`mValueTemp` çizilir): önce `nvgTextGlyphPositions()` ile her glyph'in x konumu hesaplanır (imleç/seçim için), metin kaydırılır (`mTextOffset`) ve tekrar `nvgText()` ile çizilir.

Renk `nvgFillColor()` ile, hizalama `nvgTextAlign()` ile ayarlanır (`NVG_ALIGN_LEFT/RIGHT/CENTER | NVG_ALIGN_MIDDLE`, `mAlignment`'a göre).

## 3. Metni ölçen fonksiyonlar
- `nvgTextBounds()` — metin genişliği/highlight yüksekliği (`preferredSize()` içinde de widget'ın tercih edilen boyutunu hesaplamak için kullanılır)
- `nvgImageSize()` — `mUnitsImage` varsa birim görselinin boyutu

## 4. Diğer çizilen metin öğeleri
- **Units metni**: `nvgText()` ile sağa yaslı (`NVG_ALIGN_RIGHT`) çizilir
- **Spin okları** (`mSpinnable && !focused()`): tema ikonları (`mTextBoxUpIcon`/`mTextBoxDownIcon`) `"icons"` fontuyla `nvgText()` ile çizilir

## 5. Kırpma ve düzenleme görselleri
- Görünür alan kırpma: `nvgSave()` → `nvgIntersectScissor()` → `nvgRestore()`
- **Seçim** beyaz yarı saydam dikdörtgen: `nvgRect()` + `nvgFill()`
- **İmleç** sarı dikey çizgi: `nvgMoveTo()` + `nvgLineTo()` + `nvgStrokeColor()` + `nvgStrokeWidth()` + `nvgStroke()`

## 6. Yardımcı metotlar
Glyph konumları ile imleç/seçim eşlemesi TextBox'ın kendi metotlarıyla yapılır: `updateCursor()`, `cursorIndex2Position()`, `position2CursorIndex()` — bunlar NanoVG'nin döndürdüğü `NVGglyphPosition` dizisini kullanır.

Özetle: temel çizim `nvgText()`, ölçüm `nvgTextBounds()`/`nvgTextGlyphPositions()`, kalan her şey arka plan/kırpma/seçim dekorasyonu için standart NanoVG path fonksiyonlarıyla yapılıyor.