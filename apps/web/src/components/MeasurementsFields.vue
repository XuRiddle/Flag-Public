<script setup lang="ts">
import { clothingSizeOptions, trouserSizeOptions, euShoeSizeOptions, numericMeasurementFields, politicalStatusOptions, type MeasurementsForm } from '../personal-info';
defineProps<{ values: MeasurementsForm }>();
</script>

<template>
  <div class="measurements-fields">
    <h5 class="measurements-group">身份与住宿</h5>
    <label class="field-label"><span>性别 <small>选填</small></span><select v-model="values.gender"><option value="">未填写</option><option value="MALE">男</option><option value="FEMALE">女</option><option value="OTHER">其他</option></select></label>
    <label class="field-label"><span>宿舍（具体到门牌号） <small>选填</small></span><input v-model="values.dormitory" maxlength="120" placeholder="校区、楼栋及门牌号" /></label>
    <label class="field-label"><span>政治面貌 <small>选填</small></span><select v-model="values.politicalStatus"><option value="">未填写</option><option v-for="status in politicalStatusOptions" :key="status">{{ status }}</option></select></label>
    <label class="field-label"><span>民族 <small>选填</small></span><input v-model="values.ethnicity" maxlength="30" placeholder="按本人信息填写" /></label>
    <h5 class="measurements-group">身体尺寸</h5>
    <label v-for="field in numericMeasurementFields" :key="field.key" class="field-label"><span>{{ field.label }}（{{ field.unit === 'kg' ? '千克 kg' : '厘米 cm' }}） <small>选填</small></span><input v-model.number="values[field.key]" type="number" inputmode="decimal" :min="field.min" :max="field.max" step="0.1" /></label>
    <h5 class="measurements-group">服装与鞋码</h5>
    <label class="field-label"><span>衣服尺码 <small>选填</small></span><select v-model="values.clothingSize"><option value="">未填写</option><option v-if="values.clothingSize && !clothingSizeOptions.some((item) => item.value === values.clothingSize)" :value="values.clothingSize">原有记录：{{ values.clothingSize }}</option><option v-for="size in clothingSizeOptions" :key="size.value" :value="size.value">{{ size.label }}</option></select></label>
    <label class="field-label"><span>裤子尺码 <small>选填</small></span><select v-model="values.trouserSize"><option value="">未填写</option><option v-if="values.trouserSize && !trouserSizeOptions.some((item) => item.value === values.trouserSize)" :value="values.trouserSize">原有记录：{{ values.trouserSize }}</option><option v-for="size in trouserSizeOptions" :key="size.value" :value="size.value">{{ size.label }}</option></select></label>
    <label class="field-label"><span>鞋码 <small>选填</small></span><select v-model="values.shoeSize"><option value="">未填写</option><option v-if="values.shoeSize && !euShoeSizeOptions.includes(values.shoeSize)" :value="values.shoeSize">原有记录：{{ values.shoeSize }}</option><option v-for="size in euShoeSizeOptions" :key="size" :value="size">EU {{ size }}</option></select></label>
    <p class="measurements-format-note">身体尺寸按所标单位填写数字，最多一位小数；袖长不区分左右。衣服与裤子尺码的字母为平台参考，具体版型以实物尺码表为准；鞋码统一选择欧码，支持半码。原有记录可保留或重新选择。</p>
  </div>
</template>

<style scoped>
.measurements-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; min-width: 0; }
.measurements-group { grid-column: 1 / -1; margin: 6px 0 0; font-size: 13px; color: var(--muted); }
.field-label { margin: 0; min-width: 0; }.field-label input, .field-label select { min-width: 0; width: 100%; }
small { color: var(--muted); font-size: 12px; font-weight: 400; }
.measurements-format-note { grid-column: 1 / -1; margin: 0; color: var(--muted); font-size: 12px; line-height: 1.8; }
@media (max-width: 560px) { .measurements-fields { grid-template-columns: 1fr; } }
</style>
