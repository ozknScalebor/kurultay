Bulgu doğru; `value > high` kolunda `low` yerine `high` döndürülmesi gerekiyor. Düzeltiyorum:

Paketin tamamı `_version` eksikliği yüzünden import edilemiyor (benim değişikliğimle ilgisiz). Modülü doğrudan yükleyerek test edeyim:

Düzeltme tamamlandı. ✅

**Yapılan değişiklik** (`src/humanize/bounds.py`, 6. satır):

```python
if value > high:
    return high   # önceden: return low
```

**Doğrulama:**
- `limit(10, 0, 5)` → artık `0` değil `5` döndürüyor (bulgudaki örnek senaryo düzeldi)
- `limit(-3, 0, 5)` → `0` (alt sınır kolunda değişiklik yok)
- `limit(3, 0, 5)` → `3` (aralık içindeki değerler dokunulmadı)

Artık fonksiyon docstring'indeki "Return value limited to the range [low, high]" sözünü her kolda tutuyor.