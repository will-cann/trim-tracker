/**
 * Who may create, edit, publish and archive SOPs. Used by the `sops` function
 * (to refuse) and the builder (to hide buttons), so both agree.
 *
 * Rules (decided Dec 2026):
 *  - admin / director: everything, in every department, including company-wide SOPs (no department).
 *  - department_manager: create / edit / publish / archive SOPs in their own departments only.
 *  - technician (and a manager outside their departments): read-only.
 */

import type { ReadRole } from '../rbac/readMatrix';
import type { SopDepartment } from './schema';

export type SopRole = ReadRole;

export function isDirectorOrAbove(role: SopRole | string | undefined): boolean {
  return role === 'admin' || role === 'director';
}

/** Can this person create any SOP at all? */
export function canCreateSop(role: SopRole | string | undefined, departments: readonly string[] | undefined): boolean {
  if (isDirectorOrAbove(role)) return true;
  return role === 'department_manager' && (departments?.length ?? 0) > 0;
}

/** Can this person change (edit, publish, archive) an SOP labelled `department` (`null` = company-wide)? */
export function canEditSop(
  role: SopRole | string | undefined,
  departments: readonly string[] | undefined,
  department: SopDepartment | null | undefined,
): boolean {
  if (isDirectorOrAbove(role)) return true;
  if (role !== 'department_manager') return false;
  if (!department) return false;
  return (departments ?? []).includes(department);
}

/**
 * Departments this person may file an SOP under. `null` in the list means
 * "company-wide" is allowed. Empty = cannot create.
 */
export function editableDepartments(
  role: SopRole | string | undefined,
  departments: readonly string[] | undefined,
  all: readonly SopDepartment[],
): Array<SopDepartment | null> {
  if (isDirectorOrAbove(role)) return [null, ...all];
  if (role !== 'department_manager') return [];
  return all.filter(d => (departments ?? []).includes(d));
}
