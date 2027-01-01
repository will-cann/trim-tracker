import React from 'react';
import { firstNameOf, greetingFor } from '../../lib/homeGreeting';

interface HomeGreetingProps {
    name?: string | null;
    email?: string | null;
    facility?: string | null;
    /** One-line situation sentence; omit to show just the greeting. */
    situation?: string | null;
    now?: Date;
    /** Right-aligned slot (e.g. the ambient status pill). */
    trailing?: React.ReactNode;
}

/**
 * Home header: "date · facility", then "Good morning, <first name>.", then a
 * one-line situation sentence. The sibling widget grid mounts under it.
 */
export const HomeGreeting: React.FC<HomeGreetingProps> = ({ name, email, facility, situation, now = new Date(), trailing }) => {
    const first = firstNameOf(name, email);
    const date = now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
    return (
        <div className="home-greeting">
            <div className="home-greeting-text">
                <div className="home-greeting-context">{[date, facility].filter(Boolean).join(' · ')}</div>
                <h1 className="home-greeting-title">{greetingFor(now)}{first ? `, ${first}` : ''}.</h1>
                {situation && <p className="home-greeting-situation">{situation}</p>}
            </div>
            {trailing && <div className="home-greeting-trailing">{trailing}</div>}
        </div>
    );
};
