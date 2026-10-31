"use client";

import React from 'react';
import { Home, Briefcase, MapPin, Sparkles, X, Check } from 'lucide-react';

export interface SavedAddress {
  id: string;
  label: string;
  address: string;
  lat: number;
  lng: number;
  distanceKm: number;
  savedAt: number;
}

export interface AddressPickerProps {
  addresses: SavedAddress[];
  selectedId: string | null;
  onSelect: (addr: SavedAddress) => void;
  onRemove: (id: string) => void;
  canSave: boolean;
  saving: boolean;
  saveError: string | null;
  label: string;
  onLabelChange: (v: string) => void;
  onSave: () => void;
  deliveryFeeCalculator?: (km: number) => number;
  view?: 'all' | 'cards-only' | 'save-only';
}

function getLabelIcon(label: string) {
  const l = label.toLowerCase();
  if (l.includes('home')) return <Home size={15} className="shrink-0 text-primary" />;
  if (l.includes('work') || l.includes('office')) return <Briefcase size={15} className="shrink-0 text-amber-600" />;
  return <MapPin size={15} className="shrink-0 text-slate-500" />;
}

export default function AddressPicker({
  addresses,
  selectedId,
  onSelect,
  onRemove,
  canSave,
  saving,
  saveError,
  label,
  onLabelChange,
  onSave,
  deliveryFeeCalculator,
  view = 'all',
}: AddressPickerProps) {
  const quickTags = [
    { name: 'Home', icon: <Home size={13} /> },
    { name: 'Work', icon: <Briefcase size={13} /> },
    { name: 'Other', icon: <MapPin size={13} /> },
  ];

  const showCards = view !== 'save-only' && addresses.length > 0;
  const showSave = view !== 'cards-only' && canSave;

  return (
    <div className="space-y-4">
      {/* Saved Addresses Section (Zomato-style cards) */}
      {showCards && (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <p className="text-[10px] font-black uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
              <span>Saved Delivery Addresses</span>
              <span className="text-[8px] bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded-full font-bold">
                {addresses.length}
              </span>
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {addresses.map((a) => {
              const isSelected = selectedId === a.id;
              const fee = deliveryFeeCalculator ? deliveryFeeCalculator(a.distanceKm) : null;
              return (
                <div
                  key={a.id}
                  onClick={() => onSelect(a)}
                  className={`group relative flex flex-col justify-between p-3.5 rounded-2xl cursor-pointer border-2 transition-all has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-primary has-[:focus-visible]:border-primary ${
                    isSelected
                      ? 'border-primary bg-primary/[0.04] shadow-sm ring-1 ring-primary/20'
                      : 'border-slate-100 bg-gray-50/70 hover:border-slate-200 hover:bg-gray-50'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2 mb-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <div className={`p-1.5 rounded-xl ${isSelected ? 'bg-primary/10' : 'bg-white shadow-xs'}`}>
                        {getLabelIcon(a.label)}
                      </div>
                      <label
                        htmlFor={`address-radio-${a.id}`}
                        className="text-sm font-extrabold text-gray-900 truncate cursor-pointer"
                      >
                        {a.label}
                      </label>
                      {isSelected && (
                        <span className="text-[8px] font-black uppercase bg-primary text-white px-2 py-0.5 rounded-md flex items-center gap-0.5">
                          <Check size={10} strokeWidth={3} /> Selected
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      <input
                        type="radio"
                        id={`address-radio-${a.id}`}
                        data-testid={`address-radio-${a.id}`}
                        name="saved-address"
                        checked={isSelected}
                        onChange={() => onSelect(a)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            onSelect(a);
                          }
                        }}
                        className="w-4 h-4 accent-primary cursor-pointer focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-1"
                        aria-label={`${a.label} — saved address`}
                        aria-describedby={`address-desc-${a.id}`}
                        onClick={(e) => e.stopPropagation()}
                      />
                      <button
                        type="button"
                        data-testid={`address-remove-${a.id}`}
                        aria-label={`Remove ${a.label}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemove(a.id);
                        }}
                        className="opacity-60 hover:opacity-100 text-slate-400 hover:text-red-500 p-1 rounded-lg transition-colors"
                      >
                        <X size={14} />
                      </button>
                    </div>
                  </div>

                  <p
                    id={`address-desc-${a.id}`}
                    className="text-[10px] text-slate-600 font-medium line-clamp-2 leading-relaxed mb-2"
                  >
                    {a.address}
                  </p>

                  <div className="flex items-center justify-between pt-2 border-t border-slate-100/80 text-[9px] font-bold text-slate-500">
                    <span>{a.distanceKm.toFixed(1)} km away</span>
                    {fee !== null && (
                      <span className="text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md font-black">
                        ₹{fee} base fee
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Save Current Pin Callout (Zomato-style 1-tap tag selection) */}
      {showSave && (
        <div className="p-4 bg-gradient-to-br from-primary/5 via-primary/[0.02] to-amber-500/[0.04] border-2 border-primary/20 rounded-2xl space-y-3">
          <div className="flex items-center gap-2">
            <div className="p-1.5 bg-primary/10 text-primary rounded-xl">
              <Sparkles size={16} />
            </div>
            <div>
              <p className="text-xs font-black text-gray-900 uppercase tracking-tight">Save this location for next time</p>
              <p className="text-[9px] font-bold text-slate-500">Fast 1-tap checkout on your future orders</p>
            </div>
          </div>

          {/* 1-Tap Quick Chips */}
          <div className="space-y-1.5">
            <p className="text-[9px] font-bold text-slate-400 uppercase tracking-wider">Save address as:</p>
            <div className="flex flex-wrap items-center gap-2">
              {quickTags.map((tag) => {
                const isActive = label.trim().toLowerCase() === tag.name.toLowerCase();
                return (
                  <button
                    key={tag.name}
                    type="button"
                    onClick={() => onLabelChange(tag.name)}
                    className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all active:scale-95 border-2 ${
                      isActive
                        ? 'bg-primary text-white border-primary shadow-xs'
                        : 'bg-white text-gray-700 border-slate-200 hover:border-slate-300'
                    }`}
                  >
                    {tag.icon}
                    <span>{tag.name}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Custom Nickname Input & Save CTA */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-1">
            <div className="relative flex-1">
              <input
                type="text"
                value={label}
                maxLength={30}
                onChange={(e) => onLabelChange(e.target.value)}
                placeholder="Address nickname (Home, Office, Gym...)"
                aria-label="Save this pin as"
                className="w-full px-3.5 py-2.5 bg-white border-2 border-slate-200 rounded-xl text-xs font-bold outline-none focus:border-primary text-gray-900 placeholder:text-slate-400"
              />
            </div>
            <button
              type="button"
              data-testid="save-address-row"
              onClick={onSave}
              disabled={saving || !label.trim()}
              className="bg-primary hover:bg-primary/90 text-white text-xs font-black px-5 py-2.5 rounded-xl transition-all shadow-sm active:scale-95 disabled:opacity-50 whitespace-nowrap flex items-center justify-center gap-1.5"
            >
              {saving ? 'Saving...' : 'Save Address'}
            </button>
          </div>

          {saveError && (
            <p className="text-xs font-bold text-amber-700 bg-amber-50 border border-amber-200 px-3 py-1.5 rounded-xl">
              ⚠️ {saveError}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
