import React, { useState, useRef, useEffect } from 'react';
import { ChevronDown, Plus, Trash2, Check } from 'lucide-react';

interface DepartmentSelectorProps {
  id?: string;
  value: string;
  departments: string[];
  onChange: (department: string) => void;
  onAddDepartment: (name: string) => Promise<string[]> | void;
  onDeleteDepartment: (name: string) => Promise<string[]> | void;
}

export const DepartmentSelector: React.FC<DepartmentSelectorProps> = ({
  id = 'department-selector',
  value,
  departments,
  onChange,
  onAddDepartment,
  onDeleteDepartment,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [newDeptName, setNewDeptName] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
        setErrorMsg(null);
      }
    };
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('keydown', handleEscape);
    };
  }, [isOpen]);

  const handleAdd = async () => {
    const trimmed = newDeptName.trim();
    if (!trimmed) {
      setErrorMsg('Enter a department name.');
      return;
    }

    const existing = departments.find(
      (d) => d.trim().toLowerCase() === trimmed.toLowerCase()
    );
    if (existing) {
      setErrorMsg(`"${existing}" already exists.`);
      onChange(existing);
      return;
    }

    setIsSubmitting(true);
    setErrorMsg(null);
    try {
      await onAddDepartment(trimmed);
      onChange(trimmed);
      setNewDeptName('');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async (e: React.MouseEvent, dept: string) => {
    e.stopPropagation();
    setErrorMsg(null);
    const updated = await onDeleteDepartment(dept);
    if (value.trim().toLowerCase() === dept.trim().toLowerCase()) {
      const nextList = Array.isArray(updated)
        ? updated
        : departments.filter((d) => d.trim().toLowerCase() !== dept.trim().toLowerCase());
      onChange(nextList[0] || '');
    }
  };

  const hasInputText = newDeptName.trim().length > 0;

  return (
    <div ref={containerRef} className={`relative ${isOpen ? 'z-50' : ''}`}>
      {isOpen && (
        <div
          aria-hidden="true"
          className="fixed inset-0 z-40"
          onClick={() => {
            setIsOpen(false);
            setErrorMsg(null);
          }}
        />
      )}

      <button
        id={id}
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-label="Select or manage department"
        className="relative z-50 w-full min-h-[44px] px-3 py-2 bg-slate-50 border border-slate-300 dark:bg-[#0d0f12] dark:border-[#222730] hover:border-slate-400 dark:hover:border-[#323946] rounded-xl text-xs font-semibold text-slate-900 dark:text-white flex items-center justify-between gap-2 focus:outline-none focus:border-orange-500 focus-visible:ring-2 focus-visible:ring-orange-400 transition-colors cursor-pointer"
      >
        <span className={`truncate ${!value ? 'text-slate-400 dark:text-slate-500' : ''}`}>
          {value || 'Select or add department...'}
        </span>
        <ChevronDown
          className={`w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0 transition-transform ${
            isOpen ? 'rotate-180' : ''
          }`}
        />
      </button>

      {isOpen && (
        <div
          role="dialog"
          aria-label="Manage and select departments"
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          className="absolute left-0 right-0 z-50 mt-1.5 bg-white border border-slate-200 dark:bg-[#16191e] dark:border-[#2a303c] rounded-xl shadow-xl overflow-hidden pointer-events-auto"
        >
          {/* Department List */}
          <div role="listbox" aria-label="Available departments" className="max-h-52 overflow-y-auto p-1.5 space-y-1">
            {departments.length === 0 ? (
              <div className="px-3 py-3 text-center text-[11px] text-slate-500 dark:text-slate-400">
                No departments yet. Add one below.
              </div>
            ) : (
              departments.map((dept) => {
                const isSelected = value.trim().toLowerCase() === dept.trim().toLowerCase();
                return (
                  <div
                    key={dept}
                    className={`group flex items-center justify-between gap-1 rounded-lg transition-colors ${
                      isSelected
                        ? 'bg-orange-50 text-orange-700 dark:bg-orange-500/15 dark:text-orange-400'
                        : 'text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-[#222730]'
                    }`}
                  >
                    <button
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onClick={() => {
                        onChange(dept);
                        setIsOpen(false);
                        setErrorMsg(null);
                      }}
                      className="flex-1 min-h-[44px] text-left px-2.5 py-2 text-xs font-semibold flex items-center gap-2 min-w-0 cursor-pointer rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400"
                    >
                      <Check
                        className={`w-3.5 h-3.5 shrink-0 ${
                          isSelected ? 'opacity-100 text-orange-600 dark:text-orange-400' : 'opacity-0'
                        }`}
                      />
                      <span className="truncate">{dept}</span>
                    </button>

                    <button
                      type="button"
                      onClick={(e) => handleDelete(e, dept)}
                      title={`Remove ${dept}`}
                      aria-label={`Remove department ${dept}`}
                      className="min-h-[44px] min-w-[44px] p-2 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:text-slate-500 dark:hover:text-rose-400 dark:hover:bg-rose-950/50 transition-colors cursor-pointer shrink-0 flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })
            )}
          </div>

          {/* Inline + New Department Input */}
          <div className="p-2 border-t border-slate-200 dark:border-[#2a303c] bg-slate-50/70 dark:bg-[#0d0f12]/70 space-y-1.5">
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={newDeptName}
                onChange={(e) => {
                  setNewDeptName(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    handleAdd();
                  }
                }}
                placeholder="+ New Department..."
                aria-label="New department name"
                className="flex-1 min-w-0 min-h-[44px] px-3 py-2 bg-white border border-slate-300 dark:bg-[#16191e] dark:border-[#2a303c] rounded-lg text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:border-orange-500"
              />
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleAdd();
                }}
                disabled={isSubmitting || !hasInputText}
                aria-label="Add new department"
                className={`min-h-[44px] px-3.5 py-2 rounded-lg text-xs font-bold flex items-center gap-1 transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 ${
                  hasInputText && !isSubmitting
                    ? 'bg-orange-500 hover:bg-orange-600 text-white cursor-pointer shadow-xs'
                    : 'bg-orange-500/40 text-white/70 cursor-not-allowed'
                }`}
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add</span>
              </button>
            </div>
            {errorMsg && (
              <p className="text-[11px] font-medium text-rose-600 dark:text-rose-400 px-0.5">
                {errorMsg}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
