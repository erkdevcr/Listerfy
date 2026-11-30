-- Listerfy — índices de rendimiento
-- Ejecutar UNA vez en Supabase → SQL Editor. Es seguro repetirlo.
-- Las llaves foráneas en Postgres NO crean índice automáticamente; sin estos,
-- cada lectura de ítems y cada chequeo de permisos (RLS) recorre la tabla entera.

-- Ítems por lista (la consulta más frecuente de la app)
CREATE INDEX IF NOT EXISTS idx_items_list_id ON public.items (list_id);

-- Listas de un usuario (lo usa get_my_list_ids() en TODAS las políticas RLS)
CREATE INDEX IF NOT EXISTS idx_list_members_user_id ON public.list_members (user_id);

-- Notificaciones sin leer de un usuario
CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON public.notifications (user_id, is_read);
