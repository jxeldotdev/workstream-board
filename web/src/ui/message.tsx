import type { ReactNode } from "react";

// What stands in the place of something that is empty or could not be read.
export const Message = ({ title, className = "", children }: { title: string; className?: string; children?: ReactNode }) => <div className={`msg ${className}`}><h3>{title}</h3>{children}</div>;
