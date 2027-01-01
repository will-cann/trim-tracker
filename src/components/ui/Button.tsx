import React from 'react';

/**
 * Four button variants: `primary` (chameleon, the one call to action),
 * `brand` (deep moss, emphasis), `secondary` (white, hairline) and `ghost`
 * (text only). Older names still compile and map onto those four; `danger`
 * is a secondary button with status-bad text.
 */
export type ButtonVariant = 'primary' | 'brand' | 'secondary' | 'ghost'
    | /** @deprecated use `secondary` */ 'danger'
    | /** @deprecated use `secondary` */ 'outline'
    | /** @deprecated use `brand` */ 'lion';
type ButtonSize = 'sm' | 'md' | 'lg';

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
    variant?: ButtonVariant;
    size?: ButtonSize;
    children: React.ReactNode;
}

const variantClasses: Record<ButtonVariant, string> = {
    primary: 'btn-primary',
    brand: 'btn-brand',
    secondary: 'btn-secondary',
    ghost: 'btn-ghost',
    danger: 'btn-secondary btn-danger',
    outline: 'btn-secondary',
    lion: 'btn-brand',
};

const sizeClasses: Record<ButtonSize, string> = {
    sm: 'btn-size-sm',
    md: '',
    lg: 'btn-size-lg',
};

export const Button: React.FC<ButtonProps> = ({
    variant = 'primary',
    size = 'md',
    className = '',
    children,
    ...props
}) => {
    const classes = [variantClasses[variant], sizeClasses[size], className]
        .filter(Boolean)
        .join(' ');

    return (
        <button className={classes} {...props}>
            {children}
        </button>
    );
};
