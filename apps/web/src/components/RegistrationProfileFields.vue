<script setup lang="ts">
import { computed, watch } from 'vue';
import OrganizationDepartmentSelect from './OrganizationDepartmentSelect.vue';
import OrganizationPositionSelect from './OrganizationPositionSelect.vue';
import { registrationCategories, registrationCategory, registrationCategoryLabels, registrationMemberTypeDisabled, registrationDepartmentGroup, type RegistrationCategory, type RegistrationProfile, type RegistrationMemberType } from '../registration';
import { colleges } from '../colleges';
import GradeSelect from './GradeSelect.vue';
import MemberTypeSelect from './MemberTypeSelect.vue';
import MeasurementsFields from './MeasurementsFields.vue';
import { defaultMemberType } from '../member-profile';

const profile = defineModel<RegistrationProfile>({ required: true });
const props = defineProps<{ reviewing?: boolean; allowedCategories?: readonly RegistrationCategory[] }>();
const allowed = computed(() => props.allowedCategories ?? registrationCategories);
const disabledMemberTypes = computed(() => (['reserve_first', 'reserve_second', 'formal', 'retained'] as const)
  .filter((type) => registrationMemberTypeDisabled(type, profile.value.dutyGroup, allowed.value)));
const categoryUnavailable = computed(() => !allowed.value.includes(registrationCategory(profile.value)));

function normalize() {
  if (profile.value.primaryDepartmentId) profile.value.dutyGroup = registrationDepartmentGroup(profile.value.primaryDepartmentId);
}
function gradeChanged(value:string) {
  if (!value) return;
  const memberType = defaultMemberType(value) as RegistrationMemberType;
  if (!registrationMemberTypeDisabled(memberType, profile.value.dutyGroup, allowed.value)) profile.value.memberType = memberType;
  normalize();
}
watch(() => props.allowedCategories, () => { if (props.allowedCategories) normalize(); }, { immediate: true });
</script>

<template>
  <div class="registration-fields">
    <p v-if="allowedCategories" class="registration-full registration-category-hint">开放类别：{{ allowed.map((category) => registrationCategoryLabels[category]).join('、') || '暂无' }}。主席团按组别单独控制，其他留队身份随正式役开放。</p>
    <p v-if="allowedCategories && categoryUnavailable" class="registration-full registration-category-warning" role="status">当前申报的{{ registrationCategoryLabels[registrationCategory(profile)] }}类别未开放，请选择已开放的身份或组别。</p>
    <label class="field-label"><span>姓名</span><input v-model="profile.displayName" autocomplete="name" required maxlength="80" placeholder="请输入真实姓名" /></label>
    <label class="field-label"><span>年级 <small>选填</small></span><GradeSelect v-model="profile.gradeLabel" @change="gradeChanged" /></label>
    <label class="field-label"><span>{{ reviewing ? '确认在队身份' : '在队身份' }}</span>
      <MemberTypeSelect v-model="profile.memberType" :disabled-types="disabledMemberTypes" @change="normalize" />
    </label>
    <label class="field-label"><span>书院</span><select v-model="profile.college" required><option value="" disabled>请选择书院</option><option v-for="college in colleges" :key="college">{{ college }}</option></select></label>
    <label class="field-label"><span>所属部门</span><OrganizationDepartmentSelect v-model="profile.primaryDepartmentId" :legacy-group="profile.dutyGroup" required :public-read="!reviewing" @group-change="profile.dutyGroup = $event; normalize()" /></label>
    <fieldset class="registration-positions"><legend>{{ reviewing ? '确认职务' : '申报职务' }} <small>可跨部门兼任，无职务可不选</small></legend><OrganizationPositionSelect v-model="profile.positionCodes" :member-type="profile.memberType" :public-read="!reviewing" /><p>{{ reviewing ? '任职生效后，按各职务配置的功能权限与管理范围执行。' : '申报职务不直接授予权限，审核确认后才会生效。' }}</p></fieldset>
    <label class="field-label registration-full"><span>中队／分队说明 <small>选填</small></span><input v-model="profile.organizationNote" maxlength="200" placeholder="例如：26 中队、第一分队；由管理员确认归属" /></label>
    <label class="field-label"><span>联系电话 <small>选填</small></span><input v-model="profile.phone" type="tel" autocomplete="tel" maxlength="30" /></label>
    <label class="field-label"><span>邮箱 <small>选填</small></span><input v-model="profile.email" type="email" autocomplete="email" maxlength="120" /></label>
    <fieldset class="registration-positions"><legend>基础信息 <small>全部选填</small></legend><p class="optional-size-note">可现在填写，也可注册通过后在“个人设置 → 个人资料”补充；基础信息保存无需审批。</p><MeasurementsFields :values="profile" /></fieldset>
    <label class="field-label registration-full"><span>补充说明 <small>选填</small></span><textarea v-model="profile.notes" rows="3" maxlength="500" placeholder="可说明任职情况，帮助管理员核验。请勿填写密码。"></textarea></label>
  </div>
</template>

<style scoped>
.registration-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px; }
.registration-full, .registration-positions { grid-column: 1 / -1; }
.registration-category-hint, .registration-category-warning { margin: 0; font-size: 13px; line-height: 1.8; color: var(--muted); }
.registration-category-warning { color: var(--red-700); }
.field-label { margin: 0; }
small { color: var(--muted); font-size: 12px; font-weight: 400; }
.registration-positions { min-width: 0; margin: 0; padding: 16px; border: 1px solid var(--line); border-radius: 10px; }
.registration-positions legend { padding: 0 5px; font-size: 13px; font-weight: 600; }

.registration-positions label { display: flex; align-items: center; gap: 7px; font-size: 14px; cursor: pointer; }
.registration-positions input { width: 16px; height: 16px; accent-color: var(--red-700); }
.registration-positions .unavailable { color: var(--muted); cursor: not-allowed; }
.registration-positions p { margin: 14px 0 0; color: var(--muted); font-size: 12px; line-height: 1.8; }
.registration-positions .optional-size-note { margin: 0 0 16px; }
@media (max-width: 560px) { .registration-fields { grid-template-columns: 1fr; } }
</style>
