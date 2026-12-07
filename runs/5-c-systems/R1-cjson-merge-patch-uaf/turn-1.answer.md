cJSONUtils_MergePatch'teki heap-use-after-free düzeltildi.

**Kök neden:** `merge_patch`'te (cJSON_Utils.c) patch bir nesne değilse (skaler/dizi/null) kod önce `cJSON_Delete(target)` yapıp sonra `cJSON_Duplicate(patch)` çağırıyordu. Patch target'ın kendi alt düğümü olduğunda (örnek: target = {"a":[1,2,3]}, patch = içindeki "a" dizisi) `cJSON_Delete(target)` patch'i de serbest bıraktığı için `cJSON_Duplicate` serbest belleği okuyordu.

**Düzeltme (cJSON_Utils.c:1325-1332):** `cJSON_Duplicate(patc