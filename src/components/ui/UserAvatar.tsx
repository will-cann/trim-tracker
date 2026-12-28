import React, { useState } from 'react';
import { User as UserIcon } from 'lucide-react';

interface UserAvatarProps {
    name?: string | null;
    email?: string | null;
    /** Picture URL (the profile's signed avatar URL, or Auth0's). */
    picture?: string | null;
    /** Pixel size; also sets the initials' font size. */
    size?: number;
    className?: string;
}

/** "Sarah Martinez" → "SM"; "will@x.com" → "W". */
export function initialsFor(name?: string | null, email?: string | null): string {
    const source = (name || '').trim() || (email || '').split('@')[0] || '';
    if (!source) return '';
    const words = source.split(/[\s._-]+/).filter(Boolean);
    const letters = words.length >= 2 ? words[0][0] + words[words.length - 1][0] : source.slice(0, 1);
    return letters.toUpperCase();
}

/**
 * Round profile picture with an initials fallback, used wherever the signed-in
 * person is shown (sidebar rail, Settings → Profile). A picture that fails to
 * load (expired signed URL, blocked Auth0 CDN) falls back to initials too.
 */
export const UserAvatar: React.FC<UserAvatarProps> = ({ name, email, picture, size = 32, className = '' }) => {
    // Remember which URL failed, so a new picture gets a fresh try without an effect.
    const [brokenSrc, setBrokenSrc] = useState<string | null>(null);
    const initials = initialsFor(name, email);
    const style: React.CSSProperties = { width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.38)) };

    if (picture && brokenSrc !== picture) {
        return (
            <span className={`user-avatar ${className}`} style={style}>
                <img src={picture} alt="" onError={() => setBrokenSrc(picture)} className="w-full h-full object-cover rounded-full" />
            </span>
        );
    }
    return (
        <span className={`user-avatar user-avatar--initials ${className}`} style={style} aria-hidden="true">
            {initials || <UserIcon size={Math.round(size / 2)} />}
        </span>
    );
};
